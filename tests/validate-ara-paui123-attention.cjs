'use strict';
const assert=require('node:assert/strict');
const {createFixture}=require('./helpers/ara-case-fixture.cjs');
const {syncCase,markMailHandled}=require('../api/_pa-gmail.cjs');
(async()=>{
 const f=await createFixture();
 const id='11111111-1111-4111-8111-111111111111';
 await f.db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status,first_form_data) values($1,'FIXTURE-123','Fixture','customer@example.invalid','AV_INSTALL','new_inquiry','{}')",[id]);
 await f.db.query("insert into pa_gmail_thread_links(inquiry_id,gmail_thread_id,link_source,conversation_role) values($1,'thread_1','manual','primary_conversation')",[id]);
 const old=f.raw('old_reply');old.internalDate='1796000000000';
 const newer=f.raw('new_reply');newer.internalDate='1796000001000';
 f.state.threadMessages.set('thread_1',[old]);
 const read=async()=> (await f.db.query('select * from pa_case_mail_attention where inquiry_id=$1',[id])).rows[0];
 const mark=async seen=>markMailHandled({inquiryId:id,actorId:f.actor,lastSeenInboundAt:seen,visibleInboundIds:(await f.db.query("select gmail_message_id from pa_gmail_message_index where inquiry_id=$1 and direction='inbound'",[id])).rows.map(row=>row.gmail_message_id)},f.fetchImpl);
 await syncCase({inquiryId:id,actorId:f.actor,linkedOnly:true},f.fetchImpl);
 let row=await read();assert.equal(row.attention_state,'new_customer_reply');
 await mark(row.last_seen_inbound_at.toISOString());row=await read();assert.equal(row.attention_state,'handled');assert(row.handled_at);
 await syncCase({inquiryId:id,actorId:f.actor,linkedOnly:true},f.fetchImpl);assert.equal((await read()).attention_state,'handled');
 f.state.threadMessages.set('thread_1',[old,newer]);await syncCase({inquiryId:id,actorId:f.actor,linkedOnly:true},f.fetchImpl);
 row=await read();assert.equal(row.attention_state,'new_customer_reply');
 await assert.rejects(mark(new Date(Number(old.internalDate)).toISOString()),/mail_attention_changed/);
 assert.equal((await read()).attention_state,'new_customer_reply');
 f.state.threadMessages.set('thread_1',[old]);await syncCase({inquiryId:id,actorId:f.actor,linkedOnly:true},f.fetchImpl);
 assert.equal((await read()).attention_state,'new_customer_reply');
 await mark((await read()).last_seen_inbound_at.toISOString());
 const sameTime=f.raw('same_time_reply');sameTime.internalDate=newer.internalDate;
 f.state.threadMessages.set('thread_1',[old,newer,sameTime]);
 let failAttention=true;
 const interrupted=async(url,options={})=>{
  if(failAttention&&url.includes('/pa_case_mail_attention?')&&(!options.method||options.method==='GET')){failAttention=false;throw Error('fixture_attention_interrupted');}
  return f.fetchImpl(url,options);
 };
 await assert.rejects(syncCase({inquiryId:id,actorId:f.actor,linkedOnly:true},interrupted),/fixture_attention_interrupted/);
 await syncCase({inquiryId:id,actorId:f.actor,linkedOnly:true},f.fetchImpl);
 assert.equal((await read()).attention_state,'new_customer_reply','a distinct inbound at the same timestamp is still new');
 assert.equal((await f.db.query('select count(*)::int n from pa_gmail_message_index where inquiry_id=$1',[id])).rows[0].n,3);
 const beforeSeen=(await read()).last_seen_inbound_at.toISOString();
 const visibleIds=(await f.db.query("select gmail_message_id from pa_gmail_message_index where inquiry_id=$1 and direction='inbound'",[id])).rows.map(row=>row.gmail_message_id);
 const concurrent=f.raw('concurrent_reply');concurrent.internalDate=String(Number(newer.internalDate)+1000);
 f.state.threadMessages.set('thread_1',[old,newer,sameTime,concurrent]);
 let release,started;
 const reached=new Promise(resolve=>{started=resolve;});
 const gate=new Promise(resolve=>{release=resolve;});
 const delayed=async(url,options={})=>{
  if(url.includes('/pa_case_mail_attention?')&&(!options.method||options.method==='GET')){started();await gate;}
  return f.fetchImpl(url,options);
 };
 const syncing=syncCase({inquiryId:id,actorId:f.actor,linkedOnly:true},delayed);
 await reached;
 await assert.rejects(markMailHandled({inquiryId:id,actorId:f.actor,lastSeenInboundAt:beforeSeen,visibleInboundIds:visibleIds},f.fetchImpl),/mail_attention_changed/);
 release();await syncing;
 assert.equal((await read()).attention_state,'new_customer_reply','a concurrently indexed unseen message cannot be marked handled');
 assert.equal(f.state.sendCount,0);
 console.log('PAUI123_ATTENTION_PASS: handled persistence, new inbound, stale click and stale sync');
 await f.db.close();
})().catch(error=>{console.error(error);process.exitCode=1;});
