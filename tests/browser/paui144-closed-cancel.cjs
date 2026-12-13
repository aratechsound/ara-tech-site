'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const {createFixture}=require('../helpers/ara-case-fixture.cjs');
const {syncCase,markMailHandled,resolveClosedReply,replyContext,replyPreview,sendReply,preparedReplyStatus,cancelPreparedReply}=require('../../api/_pa-gmail.cjs');
const {syncUnlinkedMail}=require('../../api/_ara-unlinked-mail.cjs');
const root=path.resolve(__dirname,'../..');
async function main(){
 const f=await createFixture();let browser,server;
 try{
  for(const name of ['20261210191538_paui133_payment_basis.sql','20261213100000_paui139_closed_reply_action.sql','20261213121000_paui143_reply_completion_guard.sql']) await f.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8'));
  const id='11111111-1111-4111-8111-111111111111',offer='33333333-3333-4333-8333-333333333333';
  await f.db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status) values($1,'SYNTH-CLOSED','Synthetic','customer@example.invalid','PA_EVENT','closed')",[id]);
  await f.db.query("insert into pa_case_progress(inquiry_id,closed_at) values($1,now()-interval '1 hour') on conflict(inquiry_id) do update set closed_at=excluded.closed_at",[id]);
  await f.db.query("insert into pa_gmail_thread_links(inquiry_id,gmail_thread_id,link_source,conversation_role) values($1,'thread_a','manual','primary_conversation')",[id]);
  await f.db.query(`insert into pa_contract_offers(id,inquiry_id,version,expires_at,issued_by,snapshot,snapshot_sha256,quote_pdf,quote_sha256) values($1,$2,1,now()+interval '1 day',$3,'{"recipient":"customer@example.invalid"}'::jsonb,repeat('a',64),convert_to('synthetic quote original bytes','utf8'),encode(sha256(convert_to('synthetic quote original bytes','utf8')),'hex'))`,[offer,id,f.actor]);
  await f.db.query(`insert into pa_contracts(id,inquiry_id,version,confirmed_at,snapshot,snapshot_sha256) select id,inquiry_id,version,now(),snapshot,encode(sha256(convert_to(snapshot::text,'utf8')),'hex') from pa_contract_offers where id=$1`,[offer]);
  const contract=(await f.db.query('select * from pa_contracts where id=$1',[offer])).rows[0];
  const raw=msg=>{const x=f.raw(msg,'thread_a');x.payload.headers.push({name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=example.invalid'});return x;};
  const first=raw('reply_one');f.state.threadMessages.set('thread_a',[first]);f.state.messages.set(first.id,first);f.state.pages=[[first.id]];
  await syncUnlinkedMail({actorId:f.actor},f.fetchImpl);
  const rows=async(sql,args=[])=>(await f.db.query(sql,args)).rows;
  const followups=async()=> (await rows('select inquiry_id,pending,unverified,reply_source_id,(dispatch_operation is not null) dispatch_locked,revision from paui139_closed_reply_action where inquiry_id=$1',[id]));
  let releaseBegin,holdBegin=false;const transport=async(url,opts={})=>{if(new URL(url).pathname.endsWith('/paui144_begin_reply')&&holdBegin){await new Promise(r=>{releaseBegin=r});holdBegin=false;}return f.fetchImpl(url,opts);};
  const integration=`export const workspaceAuth={async restore(){return {user:{id:'owner'},access_token:'fixture',expires_at:9999999999}},async current(){return this.restore()},subscribe(){}};export const readUrl=p=>'/fixture-read?path='+encodeURIComponent(p);export const legacyUrl=()=>'/unused';`;
  server=http.createServer(async(req,res)=>{const u=new URL(req.url,'http://127.0.0.1');const json=(body,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(body));};
   try{
    if(u.pathname==='/pa-ui/js/integration.mjs'){res.writeHead(200,{'content-type':'text/javascript'});return res.end(integration);}
    if(u.pathname==='/fixture-read'){
     const p=u.searchParams.get('path');let result=[];
     if(p==='/data/cases')result={cases:await rows('select * from pa_inquiries where id=$1',[id]),progress:await rows('select * from pa_case_progress where inquiry_id=$1',[id])};
     else if(p==='/data/attention'||p==='/data/case/'+id+'/attention')result=await rows('select * from pa_case_mail_attention where inquiry_id=$1',[id]);
     else if(p==='/data/closed-followups'||p==='/data/case/'+id+'/closed-followup')result=await followups();
     else if(p==='/data/desk-commercial-summary')result=[{inquiry_id:id,payment_status:'confirmed'}];
     else if(p==='/data/desk-commercial-case/'+id)result={state:{inquiry_id:id},summary:{inquiry_id:id,payment_status:'confirmed'}};
     else if(p==='/data/mail/'+id)result=await rows('select * from pa_gmail_message_index where inquiry_id=$1',[id]);
     else if(p==='/data/case/'+id+'/links')result=await rows('select * from pa_gmail_thread_links where inquiry_id=$1',[id]);
     else if(p==='/data/case/'+id+'/mail-sync'){const [x]=await rows('select state from paui041_mail_sync_state where inquiry_id=$1',[id]);const y=x?.state?.linked_sync;result={inquiry_id:id,scope:'existing_linked_threads',complete:y?.complete===true,last_success_at:y?.checked_at||null,thread_ids:y?.thread_ids||[],message_count:y?.message_count||0};}
     else if(p.startsWith('/data/commercial/'))result={estimates:[],offers:[],documents:[],billings:[]};
     else if(p.startsWith('/data/materials/'))result={cards:[],photos:[]};
     return json({ok:true,result});
    }
    if(u.pathname==='/api/pa-gmail'){
     let data='';for await(const chunk of req)data+=chunk;const input=JSON.parse(data);let result;
     if(input.action==='sync')result=await syncCase({inquiryId:id,actorId:f.actor,linkedOnly:true},f.fetchImpl);
     else if(input.action==='mark_handled')result=await markMailHandled({inquiryId:id,actorId:f.actor,lastSeenInboundAt:input.last_seen_inbound_at,visibleInboundIds:input.visible_inbound_ids},f.fetchImpl);
     else if(input.action==='reply_context')return json({ok:true,context:await replyContext({inquiryId:id,actorId:f.actor,replySourceMessageId:input.reply_source_message_id,replySourceThreadId:input.reply_source_thread_id},transport)});
     else if(input.action==='reply_preview')return json({ok:true,preview:await replyPreview({inquiryId:id,actorId:f.actor,replySourceMessageId:input.reply_source_message_id,replySourceThreadId:input.reply_source_thread_id,body:input.body,ccAddresses:input.cc_addresses,attachments:input.attachments,mode:input.mode,operationProtocol:true},transport)});
     else if(input.action==='send_confirmed_reply')result=await sendReply({inquiryId:id,actorId:f.actor,replySourceMessageId:input.reply_source_message_id,replySourceThreadId:input.reply_source_thread_id,body:input.body,ccAddresses:input.cc_addresses,attachments:input.attachments,mode:input.mode,confirmationToken:input.confirmation_token,deliveryOperation:{operationId:input.operation_id,requireOperationId:true}},transport);
     else if(input.action==='prepared_reply_status')result=await preparedReplyStatus({inquiryId:id,actorId:f.actor,operationKey:input.operation_id},transport);
     else if(input.action==='cancel_prepared_reply')result=await cancelPreparedReply({inquiryId:id,actorId:f.actor,operationKey:input.operation_id},transport);
     else if(input.action==='resolve_closed_reply')result=await resolveClosedReply({inquiryId:id,actorId:f.actor,revision:input.revision},f.fetchImpl);
     else throw Error('unexpected action '+input.action);
     return json({ok:true,result});
    }
    const file=path.resolve(root,'.'+u.pathname);if(!file.startsWith(root+path.sep))return res.writeHead(403).end();
    res.writeHead(200,{'content-type':file.endsWith('.mjs')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});return res.end(fs.readFileSync(file));
   }catch(error){console.error('FIXTURE_ERROR',error.message);return json({ok:false,code:'fixture_error'},503);}
  });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:900}});
  await page.goto('http://127.0.0.1:'+server.address().port+'/pa-admin.html');await page.locator('#toggle-filters').click();await page.locator('#filter').selectOption('action');
  const card=page.locator('[data-case="'+id+'"]');await card.waitFor();await card.click();await page.locator('.tabs [data-tab=conversation]').click();
  await page.locator('[data-reply-message="reply_one"]').click();
  await page.locator('[data-reply-body]').fill('closed synthetic draft');
  await page.locator('[data-reply-preview]').click();await page.locator('[data-reply-preview-box]').waitFor({state:'visible'});
  await page.locator('[data-reply-confirm]').check();holdBegin=true;await page.locator('[data-reply-send]').click();
  for(let i=0;i<200&&!releaseBegin;i++)await new Promise(r=>setTimeout(r,10));assert.ok(releaseBegin);
  await page.getByRole('button',{name:'送信を取り消す'}).waitFor({state:'visible'});await page.getByRole('button',{name:'送信を取り消す'}).click();
  await page.getByText('送信取消済み（未送信）。内容を編集し、再度プレビューできます。',{exact:true}).waitFor();
  assert.equal(await page.locator('[data-reply-body]').inputValue(),'closed synthetic draft');
  assert.equal((await followups())[0].pending,true);assert.equal((await followups())[0].dispatch_locked,false);
  assert.equal((await rows('select status from pa_inquiries where id=$1',[id]))[0].status,'closed');
  assert.deepEqual((await rows('select * from pa_contracts where id=$1',[offer]))[0],contract);assert.equal(f.state.sendCount,0);
  releaseBegin();await page.waitForTimeout(200);assert.equal(f.state.sendCount,0);
  await page.locator('[data-reply-close]').click();
  await page.getByRole('button',{name:'確認済みにする'}).click();await page.waitForFunction(()=>document.body.innerText.includes('確認済み'));
  assert.equal((await followups())[0].pending,true);
  await page.getByRole('button',{name:'顧客対応を完了・不要にする'}).click();await page.waitForFunction(()=>!document.querySelector('[data-action="resolve-closed-reply"]'));
  assert.equal((await followups())[0].pending,false);assert.equal((await rows('select status from pa_inquiries where id=$1',[id]))[0].status,'closed');
  const second=raw('reply_two');f.state.threadMessages.get('thread_a').push(second);f.state.messages.set(second.id,second);f.state.pages=[[second.id]];
  await syncUnlinkedMail({actorId:f.actor},f.fetchImpl);assert.equal((await followups())[0].pending,true);
  await page.locator('#refresh-cases').click();await card.waitFor();assert.match(await card.innerText(),/顧客対応・要対応/);
  assert.deepEqual((await rows('select * from pa_contracts where id=$1',[offer]))[0],contract);assert.equal(f.state.sendCount,0);
  console.log('PAUI-144 CLOSED CASE BROWSER CANCEL AND PRESERVATION: PASS real sends 0');
 }finally{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));await f.db.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1});
