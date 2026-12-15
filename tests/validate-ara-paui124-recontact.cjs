'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {chromium} = require('playwright');
const {createFixture} = require('./helpers/ara-case-fixture.cjs');
const {closeForRecontact,syncRecontactCases,replyContext} = require('../api/_pa-gmail.cjs');

async function verifyDesk(f,id,addReply){
  const root=path.resolve(__dirname,'..');
  const integration=`export const workspaceAuth={async restore(){return {user:{id:'fixture-owner'},access_token:'fixture-only',expires_at:9999999999};},async current(){return this.restore();},subscribe(){}};export const readUrl=p=>'/fixture-read?path='+encodeURIComponent(p);export const legacyUrl=()=>'/forbidden-legacy';`;
  let browser;
  const writes=[];
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const json=(data,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));};
    try{
      if(url.pathname==='/pa-ui/js/integration.mjs'){
        res.writeHead(200,{'content-type':'text/javascript'});return res.end(integration);
      }
      if(url.pathname==='/api/pa-gmail'){
        assert.equal(req.headers.authorization,'Bearer fixture-only');
        const buffers=[];for await(const b of req)buffers.push(b);
        const input=JSON.parse(Buffer.concat(buffers));
        writes.push(input.action);
        if(input.action==='close_for_recontact'){
          assert.equal(input.inquiry_id,id);
          return json({ok:true,result:await closeForRecontact({inquiryId:id,actorId:f.actor,revision:input.revision},f.fetchImpl)});
        }
        assert.equal(input.action,'sync_recontact');
        assert.deepEqual(input.case_ids,[id]);
        return json({ok:true,result:await syncRecontactCases({caseIds:[id],actorId:f.actor},f.fetchImpl)});
      }
      if(url.pathname==='/fixture-read'){
        const read=url.searchParams.get('path');
        if(read==='/data/cases'){
          return json({ok:true,result:{cases:(await f.db.query('select * from pa_inquiries where id=$1',[id])).rows,progress:[]}});
        }
        if(read==='/data/attention')return json({ok:true,result:(await f.db.query('select * from pa_case_mail_attention where inquiry_id=$1',[id])).rows});
        if(read.endsWith('/audit'))return json({ok:true,result:(await f.db.query('select * from pa_inquiry_audit where inquiry_id=$1 order by occurred_at desc',[id])).rows});
        return json({ok:true,result:[]});
      }
      const file=path.resolve(root,'.'+url.pathname);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return json({},404);
      const mime={'.mjs':'text/javascript','.js':'text/javascript','.css':'text/css','.json':'application/json','.html':'text/html; charset=utf-8'};
      res.writeHead(200,{'content-type':mime[path.extname(file)]||'application/octet-stream'});
      res.end(fs.readFileSync(file));
    }catch(error){console.error(error.message);json({ok:false,code:'fixture_error'},409);}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    browser=await chromium.launch({headless:true,...(process.env.PA_CHROME_EXECUTABLE?{executablePath:process.env.PA_CHROME_EXECUTABLE}:{})});
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
    const destination='http://127.0.0.1:'+server.address().port+'/pa-admin.html?case='+id;
    const card=page.locator('#case-list [data-case="'+id+'"]');
    await page.goto(destination);
    await card.waitFor();
    await page.locator('#open-more').click();
    await page.getByRole('button',{name:'対応終了（再連絡で再開）',exact:true}).click();
    await page.getByRole('button',{name:'対応を終了する',exact:true}).click();
    await page.getByText('対応を終了しました。「完了・見送り」で履歴を確認できます。').waitFor();
    assert.equal(await card.count(),0);
    await page.locator('#toggle-filters').click();
    await page.locator('#filter').selectOption('completed');
    await card.click();
    await page.getByRole('button',{name:'履歴',exact:true}).click();
    await page.locator('#detail-card [data-activity=case]').getByText('対応終了（再連絡で再開）',{exact:true}).waitFor();
    const readonly=await browser.newPage();
    await readonly.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
    await readonly.goto(destination+'&mail-view=readonly');
    await readonly.getByRole('button',{name:'ログアウト'}).waitFor();
    assert.deepEqual(writes,['close_for_recontact']);
    await readonly.close();
    await page.locator('#filter').selectOption('active');
    await addReply();
    await page.locator('#refresh-cases').click();
    await card.waitFor();
    assert.match(await card.innerText(),/顧客返信・未確認/);
    assert.deepEqual(writes,['close_for_recontact','sync_recontact']);
  } finally {
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
  }
}

(async () => {
  const f = await createFixture();
  try {
    for (const migration of ['20261006010000_emp001_staff_portal.sql','20261008010000_emp017_staff_link_redisplay.sql','20261206122326_paui124_customer_recontact.sql']) {
      await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',migration),'utf8'));
    }
    if(process.env.PAUI133_CLOSURE_GUARD)await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261210191538_paui133_payment_basis.sql'),'utf8'));
    const a = '11111111-1111-4111-8111-111111111111';
    const b = '22222222-2222-4222-8222-222222222222';
    const cases = [
      [a,'FIXTURE-AV','AV_INSTALL','new_inquiry','thread_a'],
      [b,'FIXTURE-PA','PA_EVENT','waiting_customer_reply','thread_b']
    ];
    for (const [id,number,type,status,thread] of cases) {
      await f.db.query('insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status) values($1,$2,$3,$4,$5,$6)',
        [id,number,'Fixture','customer@example.invalid',type,status]);
      await f.db.query("insert into pa_gmail_thread_links(inquiry_id,gmail_thread_id,link_source,conversation_role) values($1,$2,'manual','primary_conversation')",[id,thread]);
    }
    const state = async id => (await f.db.query('select i.*,p.current_step,p.close_reason,a.attention_state from pa_inquiries i left join pa_case_progress p on p.inquiry_id=i.id left join pa_case_mail_attention a on a.inquiry_id=i.id where i.id=$1',[id])).rows[0];
    const dt = Date.now();
    const inbound = (id,thread,time=dt,extra=[])=>{
      const mail=f.raw(id,thread);
      mail.internalDate=String(time);
      for (const [name,value] of [['Authentication-Results','mx.google.com; dmarc=pass header.from=example.invalid'],...extra])mail.payload.headers.push({name,value});
      return mail;
    };
    const priorA = inbound('prior_a','thread_a',dt-8000);
    const priorB = inbound('prior_b','thread_b',dt-8000);
    const sent = thread => {
      const m=f.raw('sent_'+thread,thread,'aratechsound@gmail.com');
      m.internalDate=String(dt-4000);
      m.labelIds=['SENT'];
      m.payload.headers.find(h=>h.name==='To').value='customer@example.invalid';
      return m;
    };
    f.state.threadMessages.set('thread_a',[priorA,sent('thread_a')]);
    f.state.threadMessages.set('thread_b',[priorB,sent('thread_b')]);
    const close = async (id,transport=f.fetchImpl)=>closeForRecontact({inquiryId:id,actorId:f.actor,revision:Number((await state(id)).revision)},transport);
    const scan = (id,transport=f.fetchImpl)=>syncRecontactCases({caseIds:[id],actorId:f.actor},transport);
    const rowA=await state(a), rowB=await state(b);
    assert.equal(rowA.current_step,null);
    const preClose = inbound('before_close','thread_b',Date.now());
    f.state.threadMessages.get('thread_b').push(preClose);
    await assert.rejects(close(b),/recontact_new_reply/);
    assert.equal((await state(b)).status,rowB.status);
    f.state.threadMessages.get('thread_b').pop();
    await f.db.exec('set role authenticated');
    await assert.rejects(f.db.query('select paui124_close_for_recontact($1,$2,1,now(),\'{}\')',[f.actor,a]),/permission denied/);
    await assert.rejects(f.db.query("update pa_inquiries set status='closed',recontact_closed_at=now() where id=$1",[a]),/recontact_not_eligible/);
    await f.db.exec('reset role');
    await assert.rejects(f.db.query('select paui124_close_for_recontact($1,$2,1,now(),\'{}\')',[b,a]),/not_authorized/);
    await close(a); await close(b);
    await require('./paui129-progressive-helper.cjs').benchmarkDesk(f,a,b);
    // Independent case lookups should overlap; a failed case must not block
    // successful cases in the same bounded batch.
    let inFlight=0, peak=0;
    const delayed=async (url,options)=>{
      if(String(url).includes('/pa_inquiries?')){
        inFlight++;peak=Math.max(peak,inFlight);
        try{await new Promise(resolve=>setTimeout(resolve,100));return await f.fetchImpl(url,options);}
        finally{inFlight--;}
      }
      return f.fetchImpl(url,options);
    };
    const batch=await syncRecontactCases({caseIds:[a,b],actorId:f.actor},delayed);
    assert.deepEqual(batch,{reopened:[],failed:[]});
    assert.equal(peak,2,'independent case reads should overlap');
    const oneFailure=async (url,options)=>{
      if(String(url).includes('/pa_inquiries?') && String(url).includes(a)) throw Error('fixture_case_unavailable');
      return f.fetchImpl(url,options);
    };
    assert.deepEqual(await syncRecontactCases({caseIds:[a,b],actorId:f.actor},oneFailure),{reopened:[],failed:[a]});
    assert.equal((await state(a)).status,'closed');
    assert.equal((await state(a)).current_step,null);
    assert.equal((await state(b)).current_step,rowB.current_step);
    assert.equal((await state(b)).close_reason,'awaiting_customer_recontact');
    const {filterCases,attention}=await import('../pa-ui/js/model.mjs');
    const closed = {...await state(a),attentionLoaded:true,attention:{attention_state:'new_customer_reply'}};
    assert.equal(filterCases([closed],{review:'active'}).length,0);
    assert.equal(filterCases([closed],{review:'completed'}).length,1);
    assert.equal(filterCases([closed],{review:'unread'}).length,0);
    assert.equal(attention(closed).needsReview,false);
    await scan(a);
    assert.equal((await state(a)).status,'closed');
    const oldUnseen=inbound('old_unseen','thread_a',dt-60000);
    const autoresponse=inbound('automatic','thread_a',Date.now(),[['Auto-Submitted','auto-replied']]);
    const untrusted=inbound('untrusted','thread_a',Date.now());untrusted.payload.headers.pop();
    const draft=inbound('draft','thread_a',Date.now());draft.labelIds=['DRAFT'];
    const spam=inbound('spam','thread_a',Date.now());spam.labelIds=['SPAM'];
    const outgoing=sent('thread_a');outgoing.id='recent_sent';outgoing.internalDate=String(Date.now());
    f.state.threadMessages.get('thread_a').push(oldUnseen,autoresponse,untrusted,draft,spam,outgoing);
    await scan(a);
    assert.equal((await state(a)).status,'closed');
    // A message arriving inside the Gmail-read/DB-close gap is novel even
    // though it predates the committed close timestamp.
    const closure=(await f.db.query("select details from pa_inquiry_audit where inquiry_id=$1 and action='case_closed_for_recontact'",[a])).rows[0].details;
    const next=inbound('customer_recontact','thread_a',Date.parse(closure.checked_at));
    f.state.threadMessages.get('thread_a').push(next);
    const broken = async (url,options)=>{
      if(url.endsWith('/rpc/paui124_reopen_from_reply'))throw Error('interrupted_write');
      return f.fetchImpl(url,options);
    };
    assert.deepEqual((await scan(a,broken)).failed,[a]);
    assert.equal((await state(a)).status,'closed');
    await Promise.all([scan(a),scan(a)]);
    const reopened=await state(a);
    assert.equal(reopened.inquiry_number,rowA.inquiry_number);
    assert.equal(reopened.status,'needs_confirmation');
    assert.equal(reopened.attention_state,'new_customer_reply');
    assert.equal(reopened.current_step,null);
    await scan(a);
    assert.equal((await f.db.query("select count(*)::int n from pa_inquiry_audit where inquiry_id=$1 and action='case_reopened_from_reply'",[a])).rows[0].n,1);
    assert.equal((await f.db.query("select gmail_thread_id from pa_gmail_message_index where inquiry_id=$1 and gmail_message_id='customer_recontact'",[a])).rows[0].gmail_thread_id,'thread_a');
    const reply=await replyContext({inquiryId:a,replySourceMessageId:next.id,replySourceThreadId:next.threadId},f.fetchImpl);
    assert.equal(reply.reply_source_message_id,next.id);
    assert.equal(reply.gmail_thread_id,'thread_a');
    assert.equal((await state(b)).status,'closed');
    f.state.threadMessages.get('thread_b').push(inbound('pa_recontact','thread_b',Date.now()));
    await scan(b);
    assert.equal((await state(b)).status,'needs_confirmation');
    assert.equal((await state(b)).current_step,rowB.current_step);
    assert.equal((await state(b)).close_reason,null);
    if(process.env.PAUI133_CLOSURE_GUARD){
      await assert.rejects(f.db.query("update pa_inquiries set status='closed' where id=$1",[b]),/business_completion_required/u);
      // Synthesize a pre-existing historical paid close in the isolated DB.
      await f.db.exec('alter table pa_inquiries disable trigger paui133_guard_business_close_before_update');
    }
    await f.db.query("update pa_inquiries set status='closed' where id=$1",[b]);
    if(process.env.PAUI133_CLOSURE_GUARD)await f.db.exec('alter table pa_inquiries enable trigger paui133_guard_business_close_before_update');
    await f.db.query("update pa_case_progress set close_reason='payment_received' where inquiry_id=$1",[b]);
    await scan(b);
    assert.equal((await state(b)).close_reason,'payment_received');
    assert.equal((await state(b)).status,'closed');
    const uiId='33333333-3333-4333-8333-333333333333';
    await f.db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status) values($1,'FIXTURE-DESK','Desk fixture','customer@example.invalid','AV_INSTALL','new_inquiry')",[uiId]);
    await f.db.query("insert into pa_gmail_thread_links(inquiry_id,gmail_thread_id,link_source,conversation_role) values($1,'thread_desk','manual','primary_conversation')",[uiId]);
    f.state.threadMessages.set('thread_desk',[sent('thread_desk')]);
    await verifyDesk(f,uiId,async()=>f.state.threadMessages.get('thread_desk').push(inbound('desk_recontact','thread_desk',Date.now())));
    assert.equal(f.state.sendCount,0);
    console.log('PAUI124_RECONTACT_PASS: scoped closure, common case guard, genuine reply, replay, failure recovery and no send');
  } finally {await f.db.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
