'use strict';
const assert=require('node:assert/strict');
async function main(){
 const {createReplyState,createAttemptStore}=await import('../pa-ui/js/reply-state.mjs');
 const memory=new Map(),storage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)};
 const attempts=createAttemptStore(storage),requests=[],sends=[];
 const source={inquiry_id:'case-a',gmail_message_id:'source',gmail_thread_id:'thread',direction:'inbound'};
 const context=p=>({inquiry_id:p.inquiry_id,gmail_thread_id:p.reply_source_thread_id,reply_source_message_id:p.reply_source_message_id,reply_source_explicit:true,reply_source_authority_hash:'synthetic',recipient:'customer@example.invalid',subject:'Re: synthetic',cc_addresses:[]});
 let previews=0,mode='reserved',loseCancel=false,delayNextStatus=false,rejectDelayedStatus;
 const request=async(p,valid)=>{
  assert(valid());requests.push(p);
  if(p.action==='reply_context')return {context:context(p)};
  if(p.action==='reply_preview')return {preview:{...context(p),cc_addresses:p.cc_addresses,mode:'normal',html:'<p>fixture</p>',attachments:[],operation_id:(++previews).toString(16).padStart(64,'0'),confirmation_token:'fixture',expires_at:'2099-01-01T00:00:00Z'}};
  if(p.action==='prepared_reply_status'){
   if(delayNextStatus){delayNextStatus=false;return new Promise((resolve,reject)=>{rejectDelayedStatus=reject;});}
   return {result:{state:mode}};
  }
  if(p.action==='cancel_prepared_reply'){
   if(loseCancel&&mode==='reserved'){mode='cancelled';throw Error('lost cancellation response');}
   return {result:{state:mode==='reserved'?'cancelled':'unknown'}};
  }
  if(p.action==='send_confirmed_reply')return new Promise((resolve,reject)=>sends.push({resolve,reject}));
  throw Error('unexpected request');
 };
 const state=createReplyState({request,attempts});state.setCase('case-a');await state.open(source);state.edit('body','retain synthetic body');state.edit('cc','team@example.invalid');
 await state.preview();state.confirm(true);const old=state.send();
 await state.refreshSendStatus();assert.equal(state.canCancel(),true);
 await state.cancelSend();assert.equal(state.get().error,'send_cancelled');assert.equal(state.get().body,'retain synthetic body');assert.equal(state.get().cc,'team@example.invalid');assert.equal(state.blocked(),false);
 await state.preview();state.confirm(true);const current=state.send();assert.equal(state.pending('case-a'),true);
 sends[0].reject(Error('late old request failure'));await old;assert.equal(state.pending('case-a'),true,'old finally must not release the new operation');
 mode='started';await state.refreshSendStatus();assert.equal(state.canCancel(),false);
 await state.cancelSend();assert.equal(state.blocked(),true,'started operation must remain unresolved');
 sends[1].reject(Error('ambiguous provider response'));await current;assert.equal(state.blocked(),true);
 assert.equal(requests.filter(p=>p.action==='send_confirmed_reply').length,2);
 mode='reserved';loseCancel=true;state.setCase('case-b');await state.open({...source,inquiry_id:'case-b'});state.edit('body','cancel response lost draft');await state.preview();state.confirm(true);
 const third=state.send();await state.refreshSendStatus();await state.cancelSend();
 for(let i=0;i<20&&state.get().error!=='send_cancelled';i++)await new Promise(r=>setImmediate(r));
 assert.equal(state.get().error,'send_cancelled');assert.equal(state.get().body,'cancel response lost draft');assert.equal(state.blocked(),false);
 sends[2].reject(Error('late cancelled send'));await third;
 const {RATE_LIMIT_POLICIES}=require('../api/_request-security.cjs');
 assert.notEqual(RATE_LIMIT_POLICIES.PA_GMAIL_REPLY_STATUS.bucket,RATE_LIMIT_POLICIES.PA_GMAIL_REPLY_PREVIEW.bucket);
 assert.equal(RATE_LIMIT_POLICIES.PA_GMAIL_REPLY_STATUS.maxRequests,120);
 const originalTimeout=global.setTimeout,queued=[];global.setTimeout=fn=>{queued.push(fn);return queued.length;};
 try{
  mode='unknown';loseCancel=false;state.setCase('case-c');await state.open({...source,inquiry_id:'case-c'});state.edit('body','bounded status polling');await state.preview();state.confirm(true);
  const fourth=state.send();const before=requests.filter(p=>p.action==='prepared_reply_status').length;
  for(let i=0;i<6;i++){assert.ok(queued.length,'expected scheduled status poll');queued.shift()();await new Promise(r=>setImmediate(r));}
  assert.equal(requests.filter(p=>p.action==='prepared_reply_status').length-before,6);
  assert.equal(queued.length,0,'polling must stop after the bound');
  assert.equal(state.canCancel(),false,'unknown status must not expose cancellation');
  sends[3].reject(Error('ambiguous synthetic response'));await fourth;
  mode='reserved';state.setCase('case-d');await state.open({...source,inquiry_id:'case-d'});state.edit('body','retain last confirmed status');await state.preview();state.confirm(true);
  const fifth=state.send();const beforeReserved=requests.filter(p=>p.action==='prepared_reply_status').length;
  for(let i=0;i<6;i++){assert.ok(queued.length);queued.shift()();await new Promise(r=>setImmediate(r));}
  assert.equal(requests.filter(p=>p.action==='prepared_reply_status').length-beforeReserved,6);
  assert.equal(state.get().deliveryStatus,'reserved','poll limit must retain last confirmed state');
  assert.equal(state.canCancel(),true);
  const sendCount=requests.filter(p=>p.action==='send_confirmed_reply').length;
  await state.refreshSendStatus();assert.equal(requests.filter(p=>p.action==='send_confirmed_reply').length,sendCount,'manual status check must not resend');
  sends[4].reject(Error('ambiguous synthetic response'));await fifth;
  mode='reserved';state.setCase('case-e');await state.open({...source,inquiry_id:'case-e'});state.edit('body','delayed status race');await state.preview();state.confirm(true);
  const sixth=state.send();delayNextStatus=true;const oldStatus=state.refreshSendStatus();
  await state.refreshSendStatus();await state.cancelSend();await state.preview();state.confirm(true);const seventh=state.send();
  mode='started';await state.refreshSendStatus();assert.equal(state.get().deliveryStatus,'started');
  rejectDelayedStatus(Error('old request failure'));await oldStatus;
  assert.equal(state.get().deliveryStatus,'started','old operation status error must not overwrite the new operation');
  sends[5].reject(Error('old cancelled send'));await sixth;sends[6].reject(Error('new ambiguous send'));await seventh;
 }finally{global.setTimeout=originalTimeout;}
 console.log('PAUI-144 cancellation, draft retention, delayed response and started guard: PASS');
}
main().catch(e=>{console.error(e);process.exitCode=1});
