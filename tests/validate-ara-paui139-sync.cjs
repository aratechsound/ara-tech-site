'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createFixture}=require('./helpers/ara-case-fixture.cjs');
const {syncCase,markMailHandled,resolveClosedReply,replyContext,replyPreview,sendReply,reconcileReply}=require('../api/_pa-gmail.cjs');
const {syncUnlinkedMail}=require('../api/_ara-unlinked-mail.cjs');
const {recordAcceptedMail}=require('../api/_pa-send-once.cjs');
async function main(){
 const f=await createFixture();
 try{
  for(const name of ['20261210191538_paui133_payment_basis.sql','20261213100000_paui139_closed_reply_action.sql','20261213121000_paui143_reply_completion_guard.sql'])
   await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',name),'utf8'));
  const id='11111111-1111-4111-8111-111111111111';
  await f.db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status) values($1,'SYNTH-1','Synthetic','customer@example.invalid','PA_EVENT','closed')",[id]);
  await f.db.query("insert into pa_case_progress(inquiry_id,closed_at) values($1,now()-interval '1 hour') on conflict(inquiry_id) do update set closed_at=excluded.closed_at",[id]);
  const offer='33333333-3333-4333-8333-333333333333';
  await f.db.query(`insert into pa_contract_offers(id,inquiry_id,version,expires_at,issued_by,snapshot,snapshot_sha256,quote_pdf,quote_sha256)
    values($1,$2,1,now()+interval '1 day',$3,'{"recipient":"changed@example.invalid"}'::jsonb,repeat('a',64),convert_to('synthetic quote original bytes','utf8'),encode(sha256(convert_to('synthetic quote original bytes','utf8')),'hex'))`,[offer,id,f.actor]);
  await f.db.query(`insert into pa_contracts(id,inquiry_id,version,confirmed_at,snapshot,snapshot_sha256)
    select id,inquiry_id,version,now(),snapshot,encode(sha256(convert_to(snapshot::text,'utf8')),'hex') from pa_contract_offers where id=$1`,[offer]);
  const originalContract=(await f.db.query('select * from pa_contracts where id=$1',[offer])).rows[0];
  await f.db.query("insert into pa_gmail_thread_links(inquiry_id,gmail_thread_id,link_source,conversation_role) values($1,'thread_a','manual','primary_conversation')",[id]);
  const mail=(msg,headers=[])=>{const raw=f.raw(msg,'thread_a');raw.payload.headers.push({name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=example.invalid'},...headers);return raw;};
  f.state.threadMessages.set('thread_a',[mail('reply_one')]);
  const sync=()=>syncCase({inquiryId:id,actorId:f.actor,linkedOnly:true},f.fetchImpl);
  const action=async()=>(await f.db.query('select pending,revision from paui139_closed_reply_action where inquiry_id=$1',[id])).rows[0];
  await sync();assert.deepEqual(await action(),{pending:true,revision:1});
  const row=(await f.db.query('select * from pa_case_mail_attention where inquiry_id=$1',[id])).rows[0];
  await markMailHandled({inquiryId:id,actorId:f.actor,lastSeenInboundAt:row.last_seen_inbound_at.toISOString(),visibleInboundIds:['reply_one']},f.fetchImpl);
  assert.deepEqual(await action(),{pending:true,revision:1},'read acknowledgement must not resolve response work');
  const input={inquiryId:id,actorId:f.actor,body:'合成の返信',mode:'normal',replySourceMessageId:'reply_one',replySourceThreadId:'thread_a'};
  assert.equal((await replyContext(input,f.fetchImpl)).recipient,'customer@example.invalid');
  await assert.rejects(replyPreview({...input,operationProtocol:false},f.fetchImpl),/reply_case_closed/);
  const preview=await replyPreview({...input,operationProtocol:true},f.fetchImpl);
  let releaseProvider,signalStarted;const providerStarted=new Promise(resolve=>{signalStarted=resolve});
  const transport=async(url,options)=>{
    if(new URL(url).hostname==='gmail.googleapis.com'&&new URL(url).pathname.endsWith('/messages/send')){
      f.state.sendCount++;const sent=f.raw('sent_reply','thread_a','aratechsound@gmail.com','合成の返信');sent.labelIds=['SENT'];
      signalStarted();await new Promise(resolve=>{releaseProvider=resolve});
      sent.payload.headers.find(h=>h.name==='To').value='customer@example.invalid';f.state.threadMessages.get('thread_a').push(sent);
      return new Response(JSON.stringify({id:'sent_reply',threadId:'thread_a'}),{status:200,headers:{'content-type':'application/json'}});
    }return f.fetchImpl(url,options);
  };
  const dispatch={...input,confirmationToken:preview.confirmation_token,deliveryOperation:{operationId:preview.operation_id,requireOperationId:true}};
  const sending=sendReply(dispatch,transport);await providerStarted;
  await assert.rejects(resolveClosedReply({inquiryId:id,actorId:f.actor,revision:1},f.fetchImpl),'cannot resolve during provider send');
  assert((await f.db.query('select dispatch_operation from paui139_closed_reply_action where inquiry_id=$1',[id])).rows[0].dispatch_operation);
  releaseProvider();await sending;assert.equal(f.state.sendCount,1);assert.deepEqual(await action(),{pending:true,revision:1});
  await sendReply(dispatch,transport);assert.equal(f.state.sendCount,1,'same confirmed operation must not be sent twice');
  await resolveClosedReply({inquiryId:id,actorId:f.actor,revision:1},f.fetchImpl);assert.deepEqual(await action(),{pending:false,revision:2});
  await assert.rejects(sendReply(dispatch,transport));assert.equal(f.state.sendCount,1,'resolved work must invalidate old reply authority');
  await sync();assert.deepEqual(await action(),{pending:false,revision:2},'duplicate sync must not reopen action');
  f.state.threadMessages.get('thread_a').push(mail('automatic',[{name:'Auto-Submitted',value:'auto-replied'}]));
  f.state.threadMessages.get('thread_a').push(mail('bulk_duplicate',[{name:'Precedence',value:'normal'},{name:'Precedence',value:'bulk'}]));
  const own=f.raw('own_message','thread_a','aratechsound@gmail.com');own.labelIds=['SENT'];f.state.threadMessages.get('thread_a').push(own);
  const earlier=mail('before_closure');earlier.internalDate=String(Date.now()-7200000);f.state.threadMessages.get('thread_a').push(earlier);
  await sync();assert.deepEqual(await action(),{pending:false,revision:2},'automatic response must not reopen action');
  f.state.threadMessages.get('thread_a').push(mail('reply_two'));await sync();assert.deepEqual(await action(),{pending:true,revision:3});
  await resolveClosedReply({inquiryId:id,actorId:f.actor,revision:3},f.fetchImpl);
  f.state.threadMessages.get('thread_a').push(f.raw('unverified','thread_a'));await sync();
  const uncertain=(await f.db.query('select pending,unverified from paui139_closed_reply_action where inquiry_id=$1',[id])).rows[0];
  assert.deepEqual(uncertain,{pending:true,unverified:true},'unverified sender must remain visible for review');
  await assert.rejects(replyContext({...input,replySourceMessageId:'unverified'},f.fetchImpl),'unverified sender cannot authorize a reply');
  await resolveClosedReply({inquiryId:id,actorId:f.actor,revision:5},f.fetchImpl);
  const discovered=mail('reply_global');f.state.threadMessages.get('thread_a').push(discovered);f.state.messages.set(discovered.id,discovered);f.state.pages=[[discovered.id]];
  await syncUnlinkedMail({actorId:f.actor},f.fetchImpl);
  assert.deepEqual(await action(),{pending:true,revision:7},'existing mailbox discovery must surface a linked closed case');
  const changed=f.raw('changed_recipient_reply','thread_a','changed@example.invalid');changed.payload.headers.push({name:'Authentication-Results',value:'mx.google.com; dmarc=pass header.from=example.invalid'});
  f.state.threadMessages.get('thread_a').push(changed);await sync();
  assert.deepEqual(await action(),{pending:true,revision:8},'confirmed contract recipient may differ from original inquiry');
  assert.equal((await replyContext({...input,replySourceMessageId:'changed_recipient_reply'},f.fetchImpl)).recipient,'changed@example.invalid');
  assert.deepEqual((await f.db.query('select * from pa_contracts where id=$1',[offer])).rows[0],originalContract);
  const unavailable=async(url,options)=>new URL(url).hostname==='gmail.googleapis.com'&&new URL(url).pathname.endsWith('/profile')
    ?new Response('{}',{status:503,headers:{'content-type':'application/json'}}):f.fetchImpl(url,options);
  await assert.rejects(syncCase({inquiryId:id,actorId:f.actor,linkedOnly:true},unavailable));
  assert.deepEqual(await action(),{pending:true,revision:8},'sync failure must not clear unresolved work');
  const later={...input,body:'別の合成返信',replySourceMessageId:'changed_recipient_reply'};
  const uncertainPreview=await replyPreview({...later,operationProtocol:true},f.fetchImpl);
  const uncertainDispatch={...later,confirmationToken:uncertainPreview.confirmation_token,deliveryOperation:{operationId:uncertainPreview.operation_id,requireOperationId:true}};
  const lost=async(url,options)=>{if(new URL(url).hostname==='gmail.googleapis.com'&&new URL(url).pathname.endsWith('/messages/send')){f.state.sendCount++;throw Error('synthetic provider response lost');}return f.fetchImpl(url,options);};
  await assert.rejects(sendReply(uncertainDispatch,lost));assert.equal(f.state.sendCount,2);
  await assert.rejects(resolveClosedReply({inquiryId:id,actorId:f.actor,revision:8},f.fetchImpl),'UNKNOWN send cannot be marked completed');
  await assert.rejects(sendReply(uncertainDispatch,lost));assert.equal(f.state.sendCount,2,'UNKNOWN must not resend');
  assert.equal((await reconcileReply({inquiryId:id,actorId:f.actor,lookupKey:uncertainPreview.operation_id},f.fetchImpl)).state,'unknown');
  assert.deepEqual(await action(),{pending:true,revision:8});
  const [attempt]=(await f.db.query('select * from pa_mail_send_attempts where inquiry_id=$1 and lookup_key=$2',[id,uncertainPreview.operation_id])).rows;
  await recordAcceptedMail(attempt,{gmail_message_id:'synthetic_proof',gmail_thread_id:'thread_a'},f.fetchImpl);
  const reconciled=await reconcileReply({inquiryId:id,actorId:f.actor,lookupKey:uncertainPreview.operation_id},f.fetchImpl);
  assert.equal(reconciled.state,'sent');assert.equal(f.state.sendCount,2);
  await resolveClosedReply({inquiryId:id,actorId:f.actor,revision:8},f.fetchImpl);
  assert.deepEqual(await action(),{pending:false,revision:9},'a durably recorded synthetic receipt releases the action');
  assert.equal((await f.db.query('select status from pa_inquiries where id=$1',[id])).rows[0].status,'closed');
  console.log('PAUI-139 linked sync and separate response action: PASS');
 }finally{await f.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1});
