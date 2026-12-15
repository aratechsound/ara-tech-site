const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createFixture } = require('./helpers/ara-case-fixture.cjs');
const { syncCase } = require('../api/_pa-gmail.cjs');
const mail = require('../api/pa-gmail.js');

const caseId = '11111111-1111-4111-8111-111111111111';
const source = { inquiry_id:caseId, reply_source_message_id:'source', reply_source_thread_id:'thread_1', body:'返信の合成原文' };

async function request(body) {
    const response = {
        setHeader() {},
        status(status) { this.code = status; return this; },
        json(data) { return { status:this.code, data }; }
    };
    return mail({
        method:'POST', body, socket:{remoteAddress:'127.0.0.1'},
        headers:{origin:'https://ara-tech.cc', host:'ara-tech.cc', authorization:'Bearer fixture-admin'}
    }, response);
}

function runWorkerRequest(body, {killAt}={}) {
    return new Promise((resolve, reject) => {
        const worker = fork(__filename, ['--isolated-request'], {
            env: Object.fromEntries(Object.entries(process.env).filter(([key]) =>
                /^(?:SUPABASE_(?:URL|SERVICE_ROLE_KEY)|GMAIL_(?:CLIENT_ID|CLIENT_SECRET|REFRESH_TOKEN|SENDER_ADDRESS|REPLY_TO|NOTIFICATION_ADDRESS)|RATE_LIMIT_HASH_SECRET|ALLOWED_ORIGINS)$/.test(key))),
            stdio:['ignore','inherit','inherit','ipc']
        });
        let result;
        worker.on('error', reject);
        worker.on('message', async message => {
            if (message.type === 'result') {
                result = message.response;
                return;
            }
            const begin=message.target?.endsWith('/paui144_begin_reply');
            if(begin&&killAt==='before-start'){worker.kill('SIGKILL');return;}
            try {
                const response = await global.fetch(message.target, message.options);
                if(begin&&killAt==='after-start'){worker.kill('SIGKILL');return;}
                worker.send({ type:'fetch-result', id:message.id, status:response.status, data:await response.json() });
            } catch {
                worker.send({ type:'fetch-result', id:message.id, failed:true });
            }
        });
        worker.on('exit', (code,signal) => {
            if(killAt&&signal==='SIGKILL'){resolve({killed:true});return;}
            if (code === 0 && result) resolve(result);
            else reject(Error('Isolated mail request process failed'));
        });
        worker.send({ type:'request', body });
    });
}

function receiveWorkerRequest() {
    let nextId = 0;
    const pending = new Map();
    global.fetch = (target, options) => new Promise((resolve, reject) => {
        const id = ++nextId;
        pending.set(id,{ resolve, reject });
        process.send({ type:'fetch', id, target:String(target), options });
    });
    process.on('message', async message => {
        if (message.type === 'request') {
            const response = await request(message.body);
            process.send({ type:'result', response }, () => process.disconnect());
            return;
        }
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.failed) reject(Error('Isolated upstream request failed'));
        else resolve({ ok:message.status < 400, status:message.status, json:async () => message.data });
    });
}

async function main() {
    const fixture = await createFixture();
    const { db, actor, state, fetchImpl } = fixture;
    for(const name of ['20261210191538_paui133_payment_basis.sql','20261213100000_paui139_closed_reply_action.sql','20261213121000_paui143_reply_completion_guard.sql'])
        await db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',name),'utf8'));
    const originalFetch = global.fetch;
    let authChecks = 0;
    let denyDispatchActor = false;
    let loseResponse = false;
    let allowRate = true;
    let failAudit = false;
    let failIndex = false;
    let failReceipt = false;
    let holdBegin = false, releaseBegin = null, loseBeginResponse = false;
    let providerSent = null;
    let messageIdHeader;
    const json = (body, status = 200) => ({ok:status < 400, status, json:async () => body});
    global.fetch = async (target, options) => {
        const url = new URL(target);
        if (url.pathname === '/auth/v1/user' && ++authChecks === 2 && denyDispatchActor) return json({},401);
        if (url.pathname.endsWith('/consume_rate_limit')) {
            return json([{allowed:allowRate, remaining:0, retry_after_seconds:10, limit:JSON.parse(options.body).p_limit}]);
        }
        if (url.pathname.endsWith('/paui114_record_reply_audit') && failAudit) return json({},503);
        if (url.pathname.endsWith('/pa_gmail_message_index') && options.method === 'POST' && failIndex) return json({},503);
        if (url.pathname.endsWith('/pa_mail_send_results') && options.method === 'POST' && failReceipt) return json({},503);
        if (url.pathname.endsWith('/paui144_begin_reply') && holdBegin) {
            await new Promise(resolve=>{releaseBegin=resolve;});
            holdBegin=false;
        }
        if (url.pathname.endsWith('/paui144_begin_reply') && loseBeginResponse) {
            await fetchImpl(target,options);
            throw Error('isolated lost begin response');
        }
        if (url.hostname === 'gmail.googleapis.com' && url.pathname.endsWith('/messages/send')) {
            state.sendCount++;
            const mime = Buffer.from(JSON.parse(options.body).raw,'base64url').toString();
            messageIdHeader = mime.match(/^Message-ID: (.*)\r?$/m)?.[1]?.trim();
            if (loseResponse) throw Error('isolated connection lost after dispatch');
            return json({id:'sent_' + state.sendCount, threadId:'thread_1'});
        }
        if (url.hostname === 'gmail.googleapis.com' && url.pathname.endsWith('/messages') && providerSent &&
            url.searchParams.get('q') === 'in:sent rfc822msgid:' + messageIdHeader.slice(1,-1)) {
            return json({messages:[{id:providerSent.id}]});
        }
        return fetchImpl(target, options);
    };
    const sentOriginal = (id, body, subject) => {
        const original = fixture.raw(id,'thread_1',state.mailbox,body);
        original.labelIds = ['SENT'];
        original.internalDate = String(Date.now());
        for (const header of original.payload.headers) {
            if (header.name === 'To') header.value = 'customer@example.invalid';
            if (header.name === 'Subject') header.value = subject;
            if (header.name === 'Message-ID') header.value = messageIdHeader;
        }
        state.messages.set(id,original);
        state.threadMessages.get('thread_1').push(original);
        return original;
    };
    try {
        for (const table of ['pa_mail_send_attempts','pa_mail_send_results']) {
            const {rows:[permissions]} = await db.query(`
                select relrowsecurity as rls,
                  has_table_privilege('authenticated',oid,'select') as browser_read,
                  has_table_privilege('anon',oid,'insert') as anon_insert,
                  has_table_privilege('service_role',oid,'insert') as service_insert,
                  has_table_privilege('service_role',oid,'update') as service_update
                from pg_class where oid=$1::regclass`,['public.'+table]);
            assert.deepEqual(permissions,{rls:true,browser_read:false,anon_insert:false,service_insert:true,service_update:false});
        }
        const { rows:[auditPermissions] } = await db.query(`
            select has_function_privilege('anon','public.paui114_record_reply_audit(text)','execute') as anon,
              has_function_privilege('authenticated','public.paui114_record_reply_audit(text)','execute') as browser,
              has_function_privilege('service_role','public.paui114_record_reply_audit(text)','execute') as service`);
        assert.deepEqual(auditPermissions,{anon:false,browser:false,service:true});
        await db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status) values($1,'PA-FIXTURE-114','Fixture','customer@example.invalid','AV_INSTALL','new_inquiry')",[caseId]);
        await db.query("insert into pa_gmail_thread_links(inquiry_id,gmail_thread_id,link_source,conversation_role) values($1,'thread_1','manual','primary_conversation')",[caseId]);
        const inbound = fixture.raw('source','thread_1');
        state.messages.set(inbound.id,inbound);
        state.threadMessages.set('thread_1',[inbound]);
        await syncCase({inquiryId:caseId,actorId:actor,linkedOnly:true},fetchImpl);
        const preview = await request({ ...source, action:'reply_preview' });
        assert.equal(preview.status,200);
        const send = { ...source, action:'send_reply', lookup_key:'a'.repeat(64), confirmation_token:preview.data.preview.confirmation_token };
        const priorToDispatch = async (code, status) => {
            const response = await request(send);
            assert.deepEqual(response, { status, data:{ok:false,code,delivery_attempt:'not_started'} });
            assert.equal(state.sendCount,0);
        };
        await db.query("update pa_inquiries set status='closed' where id=$1",[caseId]);
        await priorToDispatch('reply_case_closed',409);
        await db.query("update pa_inquiries set status='new_inquiry' where id=$1",[caseId]);
        await db.query("update pa_inquiries set email='changed@example.invalid' where id=$1",[caseId]);
        await priorToDispatch('reply_target_unavailable',400);
        await db.query("update pa_inquiries set email='customer@example.invalid' where id=$1",[caseId]);
        denyDispatchActor = true;
        authChecks = 0;
        await priorToDispatch('not_authorized',401);
        assert.equal(authChecks,2);
        denyDispatchActor = false;
        allowRate = false;
        await priorToDispatch('rate_limited',429);
        allowRate = true;
        const cancelPreview=await request({...source,body:'取消の合成本文',action:'reply_preview',operation_protocol:1});
        const cancelOperation=cancelPreview.data.preview.operation_id;
        holdBegin=true;
        const cancelledSend=request({...source,body:'取消の合成本文',action:'send_confirmed_reply',operation_id:cancelOperation,confirmation_token:cancelPreview.data.preview.confirmation_token});
        for(let i=0;i<200&&!releaseBegin;i++)await new Promise(resolve=>setTimeout(resolve,5));
        assert.ok(releaseBegin,'send must reach the pre-provider start boundary');
        const status=await request({action:'prepared_reply_status',inquiry_id:caseId,operation_id:cancelOperation});
        assert.equal(status.data.result.state,'reserved');
        const cancelled=await request({action:'cancel_prepared_reply',inquiry_id:caseId,operation_id:cancelOperation});
        assert.equal(cancelled.data.result.state,'cancelled');
        releaseBegin();
        assert.equal((await cancelledSend).data.code,'send_outcome_unknown');
        assert.equal(state.sendCount,0,'cancelled operation must never reach provider');
        const replay=await request({...source,body:'取消の合成本文',action:'send_confirmed_reply',operation_id:cancelOperation,confirmation_token:cancelPreview.data.preview.confirmation_token});
        assert.equal(replay.data.code,'send_outcome_unknown');
        assert.equal(state.sendCount,0,'cancelled operation replay must never reach provider');
        assert.equal((await request({action:'prepared_reply_status',inquiry_id:caseId,operation_id:cancelOperation})).data.result.state,'cancelled');
        await db.exec('begin');
        const lostPreview=await request({...source,body:'応答喪失の合成本文',action:'reply_preview',operation_protocol:1});
        const lostOperation=lostPreview.data.preview.operation_id;
        loseBeginResponse=true;
        const lost=await request({...source,body:'応答喪失の合成本文',action:'send_confirmed_reply',operation_id:lostOperation,confirmation_token:lostPreview.data.preview.confirmation_token});
        loseBeginResponse=false;
        assert.equal(lost.data.code,'send_outcome_unknown');
        assert.equal(state.sendCount,0,'lost start response must not reach provider');
        assert.equal((await request({action:'prepared_reply_status',inquiry_id:caseId,operation_id:lostOperation})).data.result.state,'started');
        assert.equal((await request({action:'cancel_prepared_reply',inquiry_id:caseId,operation_id:lostOperation})).data.result.state,'unknown');
        await db.exec('rollback');
        for(const phase of ['before-start','after-start']){
            await db.exec('begin');
            const p=await request({...source,body:'プロセス停止の合成本文 '+phase,action:'reply_preview',operation_protocol:1});
            const operation=p.data.preview.operation_id;
            assert.deepEqual(await runWorkerRequest({...source,body:'プロセス停止の合成本文 '+phase,action:'send_confirmed_reply',operation_id:operation,confirmation_token:p.data.preview.confirmation_token},{killAt:phase}),{killed:true});
            assert.equal(state.sendCount,0,'killed process must not reach provider');
            const current=(await request({action:'prepared_reply_status',inquiry_id:caseId,operation_id:operation})).data.result.state;
            assert.equal(current,phase==='before-start'?'reserved':'started');
            const outcome=(await request({action:'cancel_prepared_reply',inquiry_id:caseId,operation_id:operation})).data.result.state;
            assert.equal(outcome,phase==='before-start'?'cancelled':'unknown');
            await db.exec('rollback');
        }
        loseResponse = true;
        const unknown = await request(send);
        assert.deepEqual(unknown,{status:409,data:{ok:false,code:'send_outcome_unknown'}});
        assert.deepEqual(await request(send),unknown);
        assert.equal(state.sendCount,1);
        loseResponse = false;
        const blockedPreview=await request({...source,body:'別操作',action:'reply_preview',operation_protocol:1});
        const blockedRequest={...source,body:'別操作',action:'send_confirmed_reply',
            operation_id:blockedPreview.data.preview.operation_id,confirmation_token:blockedPreview.data.preview.confirmation_token};
        assert.deepEqual((await request(blockedRequest)).data,{ok:false,code:'case_reply_unresolved',delivery_attempt:'not_started'});
        assert.equal(state.sendCount,1);
        await db.query("update pa_mail_send_attempts set started_at=now()-interval '70 second' where lookup_key=$1",[send.lookup_key]);
        providerSent = sentOriginal('sent_1',source.body,preview.data.preview.subject);
        assert.equal((await request({action:'reconcile_reply',inquiry_id:caseId,lookup_key:send.lookup_key})).data.result.readback_pending,false);

        const confirmBody = async (body, lookupKey) => {
            const next = await request({ ...source, body, action:'reply_preview' });
            assert.equal(next.status,200);
            return { ...send, body, lookup_key:lookupKey, confirmation_token:next.data.preview.confirmation_token };
        };
        const changed = await confirmBody('別の内容',send.lookup_key);
        assert.equal((await request(changed)).data.code,'mail_operation_conflict');
        assert.equal(state.sendCount,1);

        const next = await confirmBody('並行の一回だけ送信', 'b'.repeat(64));
        failAudit = true;
        const simultaneous = await Promise.all([request(next),request(next)]);
        const accepted = simultaneous.find(r=>r.status===200);
        assert.equal(accepted?.data.result.gmail_message_id,'sent_2');
        assert.equal(accepted.data.result.readback_pending,true);
        assert.equal(state.sendCount,2);
        assert.equal((await request(next)).data.result.gmail_message_id,'sent_2');
        assert.equal(state.sendCount,2);
        const acceptedMessage = fixture.raw('sent_2','thread_1',state.mailbox,next.body);
        acceptedMessage.labelIds = ['SENT'];
        acceptedMessage.payload.headers.find(h=>h.name==='To').value = 'customer@example.invalid';
        state.threadMessages.get('thread_1').push(acceptedMessage);
        const repair = {action:'reconcile_reply', inquiry_id:caseId, lookup_key:next.lookup_key};
        failIndex = true;
        failAudit = false;
        const { rows:[operation] } = await db.query('select operation_key from pa_mail_send_attempts where lookup_key=$1',[next.lookup_key]);
        await db.exec('set role service_role');
        try {
            assert.equal((await db.query('select public.paui114_record_reply_audit($1) as recorded',[operation.operation_key])).rows[0].recorded,true);
        } finally {
            await db.exec('reset role');
        }
        for (const response of await Promise.all([request(repair),request(repair)])) {
            assert.equal(response.data.result.gmail_message_id,'sent_2');
            assert.equal(response.data.result.readback_pending,true);
        }
        failIndex = false;
        assert.equal((await request(repair)).data.result.readback_pending,false);
        assert.equal((await db.query("select count(*)::int as count from pa_inquiry_audit where action='gmail_case_reply_sent' and details->>'gmail_message_id'='sent_2'")).rows[0].count,1);
        assert.deepEqual((await db.query("select inquiry_id, direction from pa_gmail_message_index where gmail_message_id='sent_2'")).rows,[{inquiry_id:caseId,direction:'outbound'}]);
        assert.equal(state.sendCount,2);

        const third = await confirmBody('SENT原本による回復', 'c'.repeat(64));
        failReceipt = true;
        assert.equal((await request(third)).data.code,'send_outcome_unknown');
        assert.match(messageIdHeader,/^<pa-once-[a-f0-9]{64}@ara-tech\.cc>$/);
        const recover = {action:'reconcile_reply', inquiry_id:caseId, lookup_key:third.lookup_key};
        assert.equal((await request(recover)).data.result.state,'unknown');
        assert.equal(state.sendCount,3);
        await db.query("update pa_mail_send_attempts set started_at=now()-interval '70 second' where lookup_key=$1",[third.lookup_key]);
        providerSent = sentOriginal('sent_3',third.body,preview.data.preview.subject);
        failReceipt = false;
        const recovered = await request(recover);
        assert.equal(recovered.data.result.gmail_message_id,'sent_3');
        assert.equal(recovered.data.result.readback_pending,false);
        assert.equal((await request(third)).data.result.gmail_message_id,'sent_3');
        assert.equal(state.sendCount,3);
        const newOperation = async () => {
            const response=await request({...source,action:'reply_preview',operation_protocol:1});
            assert.equal(response.status,200);
            const {operation_id,confirmation_token}=response.data.preview;
            assert.match(operation_id,/^[a-f0-9]{64}$/);
            return {...source,action:'send_confirmed_reply',operation_id,confirmation_token};
        };
        const firstConfirmed=await newOperation();
        assert.equal((await request({...firstConfirmed,body:'変更した本文'})).data.code,'invalid_confirmation');
        assert.equal((await request({...firstConfirmed,operation_id:'f'.repeat(64)})).data.code,'invalid_confirmation');
        assert.equal((await request({...firstConfirmed,action:'send_reply'})).data.code,'invalid_confirmation');
        const attachedDraft = {...source,attachments:[{
            filename:'確認資料.txt',mime_type:'text/plain',data:Buffer.from('confirmed file').toString('base64url')
        }]};
        const approvedAttachment = await request({...attachedDraft,action:'reply_preview',operation_protocol:1});
        assert.equal(approvedAttachment.status,200);
        const attachedSend = {...attachedDraft,action:'send_confirmed_reply',
            operation_id:approvedAttachment.data.preview.operation_id,
            confirmation_token:approvedAttachment.data.preview.confirmation_token};
        const changedAttachment={...attachedDraft.attachments[0],data:Buffer.from('different file').toString('base64url')};
        assert.equal((await request({...attachedSend,attachments:[changedAttachment]})).data.code,'invalid_confirmation');
        const realNow = Date.now;
        try {
            Date.now = () => Date.parse(approvedAttachment.data.preview.expires_at) + 1;
            assert.equal((await request(attachedSend)).data.code,'invalid_confirmation');
        } finally {
            Date.now = realNow;
        }
        assert.equal(state.sendCount,3);

        const confirmedResults=await Promise.all([runWorkerRequest(firstConfirmed),runWorkerRequest(firstConfirmed)]);
        assert(confirmedResults.some(response=>response.data.result?.gmail_message_id==='sent_4'));
        assert.equal(state.sendCount,4);
        assert.equal((await runWorkerRequest(firstConfirmed)).data.result.gmail_message_id,'sent_4');
        assert.equal(state.sendCount,4);
        const secondConfirmed=await newOperation();
        assert.notEqual(firstConfirmed.operation_id,secondConfirmed.operation_id);
        assert.equal((await request(secondConfirmed)).data.result.gmail_message_id,'sent_5');
        assert.equal(state.sendCount,5);
        console.log('PAUI-114: passed pre-dispatch attachment and expiry checks, independent process replay, saved receipt, audit and index repair, and exact SENT recovery. Real sends: 0.');
    } finally {
        global.fetch = originalFetch;
        await db.close();
    }
}
if (process.argv.includes('--isolated-request')) receiveWorkerRequest();
else main().catch(error => { console.error(error); process.exitCode = 1; });
