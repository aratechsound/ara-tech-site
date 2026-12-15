import assert from 'node:assert/strict';
import {createReplyState,createAttemptStore,encodeAttachments} from '../pa-ui/js/reply-state.mjs';
const checks=[];
const check=async(name,fn)=>{await fn();checks.push(name);};
const A='case-a',B='case-b';
const row=(id='m1',thread='t1',caseId=A)=>({inquiry_id:caseId,gmail_message_id:id,gmail_thread_id:thread,direction:'inbound',subject:'Fixture'});
const memory=()=>{const m=new Map();return {getItem:k=>m.get(k),setItem:(k,v)=>m.set(k,v),m};};
const context=p=>({inquiry_id:p.inquiry_id,gmail_thread_id:p.reply_source_thread_id,reply_source_message_id:p.reply_source_message_id,reply_source_explicit:true,reply_source_authority_hash:'source-'+p.reply_source_message_id,recipient:'customer@example.invalid',subject:'Re: Fixture',cc_addresses:[],allowed_cc:[]});
function fixture({storage=memory(),transport}={}){let time=1000;const calls=[];const response=p=>p.action==='reply_context'?{context:context(p)}:p.action==='reply_preview'?{preview:{...context(p),cc_addresses:p.cc_addresses,body:p.body,mode:p.mode,html:'<p>ARA-TECH</p>',attachments:p.attachments.map(a=>({...a,size:3})),operation_id:calls.length.toString(16).padStart(64,'0'),confirmation_token:'fixture-only',expires_at:new Date(time+60000).toISOString()}}:{result:{gmail_message_id:'sent-fixture',gmail_thread_id:p.reply_source_thread_id}};
 const request=async(p,valid)=>{calls.push(structuredClone(p));assert(valid());return transport?transport(p,valid,response):response(p);};
 const state=createReplyState({request,attempts:createAttemptStore(storage),readSent:async r=>({links:[{inquiry_id:r.caseId,gmail_thread_id:r.threadId}],messages:[{inquiry_id:r.caseId,gmail_message_id:r.messageId,gmail_thread_id:r.threadId,direction:'outbound',sent_at:'2026-11-07T00:00:00Z'}]}),now:()=>time});state.setCase(A);
 return {state,calls,storage,tick:()=>{time+=61000;state.expire();}};
}
async function ready(f){await f.state.open(row());f.state.edit('body','Unsent local fixture');await f.state.preview();assert.equal(f.state.get().phase,'ready');f.state.confirm(true);}
await check('opening is context-only; no preview token, send, sync or handled write',async()=>{const f=fixture();await f.state.open(row());assert.deepEqual(f.calls.map(c=>c.action),['reply_context']);assert.equal(f.state.get().preview,null);});
await check('old runtime preview leaves the draft and never enables dispatch',async()=>{
  const f=fixture({transport:(payload,valid,response)=>{
    const result=response(payload);
    if(result.preview)delete result.preview.operation_id;
    return result;
  }});
  await f.state.open(row());
  f.state.edit('body','Retain this draft');
  await f.state.preview();
  assert.equal(f.state.get().error,'reply_protocol_unavailable');
  assert.equal(f.state.get().body,'Retain this draft');
  assert.equal(f.state.canSend(),false);
  await f.state.send();
  assert.deepEqual(f.calls.map(call=>call.action),['reply_context','reply_preview']);
});
await check('form reply requires the saved customer; a mismatch keeps preview and send unavailable',async()=>{
 const f=fixture();
 await f.state.open(row(),{formRecipient:'different@example.invalid'});
 assert.equal(f.state.get().error,'invalid_reply_binding');
 f.state.edit('body','fixture');
 await f.state.preview();
 await f.state.send();
 assert.deepEqual(f.calls.map(call=>call.action),['reply_context']);
});
await check('form reply sends new content twice with separate approvals and one transport per click',async()=>{
 const f=fixture();
 for(const body of ['first additional message','second additional message']){
  await f.state.open(row(),{formRecipient:'customer@example.invalid'});
  assert.equal(f.state.get().body,'');
  f.state.edit('body',body);
  await f.state.preview();
  await f.state.send();
  f.state.confirm(true);
  await Promise.all([f.state.send(),f.state.send()]);
  assert.equal(f.state.get().phase,'sent');
 }
 assert.deepEqual(f.calls.filter(call=>call.action==='send_confirmed_reply').map(call=>call.body),['first additional message','second additional message']);
});
await check('source change retains draft and binds the selected secondary thread',async()=>{const f=fixture();await ready(f);await f.state.open(row('m2','t2'));assert.equal(f.state.get().body,'Unsent local fixture');assert.equal(f.state.canSend(),false);await f.state.preview();assert.equal(f.calls.at(-1).reply_source_message_id,'m2');assert.equal(f.calls.at(-1).reply_source_thread_id,'t2');});
await check('body CC and attachment edits invalidate every previous confirmation',async()=>{for(const [field,value]of [['body','edited'],['cc','peer@example.invalid'],['attachments',[{filename:'a',mime_type:'text/plain',data:'YWJj',size:3}]]]){const f=fixture();await ready(f);f.state.edit(field,value);assert.equal(f.state.get().preview,null);assert.equal(f.state.canSend(),false);}});
await check('case switch isolates and restores in-memory body without confirmation',async()=>{const f=fixture();await ready(f);f.state.setCase(B);assert.equal(f.state.get().body,'');await assert.rejects(()=>f.state.open(row()),/invalid_reply_source/);f.state.setCase(A);assert.equal(f.state.get().body,'Unsent local fixture');assert.equal(f.state.get().preview,null);});
await check('outbound, unindexed and malformed sources fail before transport',async()=>{const f=fixture();for(const bad of [{...row(),direction:'outbound'},{...row(),index_state:'not_indexed'},row('bad/id')])await assert.rejects(()=>f.state.open(bad));assert.equal(f.calls.length,0);});
await check('typing during context request preserves draft and accepts bound context',async()=>{let release;const f=fixture({transport:(p,v,res)=>new Promise(r=>{release=()=>r(res(p));})});const opening=f.state.open(row());f.state.edit('body','typed while loading');release();await opening;assert.equal(f.state.get().phase,'editing');assert.equal(f.state.get().body,'typed while loading');});
await check('late context from another source is discarded',async()=>{const pending=[];const f=fixture({transport:(p,v,res)=>new Promise(r=>pending.push(()=>r(res(p))))});const one=f.state.open(row()),two=f.state.open(row('m2','t2'));pending[1]();await two;pending[0]();await one;assert.equal(f.state.get().context.reply_source_message_id,'m2');});
await check('late preview cannot restore approval after edit or case switch',async()=>{for(const change of [f=>f.state.edit('body','changed'),f=>f.state.setCase(B)]){let release;const f=fixture({transport:(p,v,res)=>p.action==='reply_preview'?new Promise(r=>{release=()=>r(res(p));}):res(p)});await f.state.open(row());f.state.edit('body','fixture');const promise=f.state.preview();change(f);release();await promise;assert.equal(f.state.get().preview,null);assert.equal(f.state.canSend(),false);}});
await check('preview cannot change case source recipient subject hash or mode',async()=>{for(const [k,v]of [['inquiry_id',B],['gmail_thread_id','foreign'],['reply_source_message_id','foreign'],['recipient','foreign@example.invalid'],['subject','foreign'],['reply_source_authority_hash','foreign'],['mode','invoice']]){const f=fixture({transport:(p,v,res)=>{const d=res(p);if(d.preview)d.preview[k]=v;return d;}});await f.state.open(row());f.state.edit('body','fixture');await f.state.preview();assert.equal(f.state.get().preview,null);}});
await check('expiry and Auth invalidation revoke final confirmation',async()=>{for(const invalidate of [f=>f.tick(),f=>f.state.invalidateAuth(),f=>f.state.clearAuth()]){const f=fixture();await ready(f);invalidate(f);assert.equal(f.state.canSend(),false);assert.equal(f.state.get().preview,null);}});
await check('explicit checkbox required; double click reaches send transport once',async()=>{let release;const f=fixture({transport:(p,v,res)=>p.action==='send_confirmed_reply'?new Promise(r=>{release=()=>r(res(p));}):res(p)});await ready(f);f.state.confirm(false);await f.state.send();assert.equal(f.calls.filter(p=>p.action==='send_confirmed_reply').length,0);f.state.confirm(true);const sent=f.state.send();await f.state.send();release();await sent;assert.equal(f.calls.filter(p=>p.action==='send_confirmed_reply').length,1);assert.equal(f.state.get().phase,'sent');});
await check('response loss blocks retry after edit source change close and reload; no secrets in attempt store',async()=>{const storage=memory(),f=fixture({storage,transport:(p,v,res)=>{if(p.action==='send_confirmed_reply')throw Error('response lost');return res(p);}});await ready(f);await f.state.send();assert.equal(f.state.get().phase,'unknown');f.state.edit('body','new');await f.state.open(row('m2','t2'));await f.state.preview();await f.state.send();assert.equal(f.calls.filter(p=>p.action==='send_confirmed_reply').length,1);const reloaded=fixture({storage});await reloaded.state.open(row());assert.equal(reloaded.state.blocked(),true);const raw=[...storage.m.values()].join();assert.doesNotMatch(raw,/fixture-only|Unsent local|customer@example|access_token/);});
await check('verified pre-dispatch rejection retains the draft and requires another preview',async()=>{
  let rejectDispatch=true;
  const f=fixture({transport:(p,v,res)=>{
    if(p.action==='send_confirmed_reply'&&rejectDispatch)throw Object.assign(Error('rate_limited'),{beforeDispatch:true});
    return res(p);
  }});
  await ready(f);
  const attachments=[{filename:'資料.txt',mime_type:'text/plain',data:'YWJj',size:3}];
  f.state.edit('attachments',attachments);
  await f.state.preview();
  f.state.confirm(true);
  await f.state.send();
  assert.equal(f.state.get().phase,'editing');
  assert.equal(f.state.get().error,'rate_limited');
  assert.equal(f.state.get().body,'Unsent local fixture');
  assert.deepEqual(f.state.get().attachments,attachments);
  assert.equal(f.state.get().preview,null);
  assert.equal(f.state.blocked(),false);
  assert.equal(f.state.canSend(),false);
  rejectDispatch=false;
  await f.state.preview();
  f.state.confirm(true);
  await f.state.send();
  assert.equal(f.state.get().phase,'sent');
});
await check('history read never clears UNKNOWN lock or sends',async()=>{const f=fixture({transport:(p,v,res)=>{if(p.action==='send_confirmed_reply')throw Error('lost');return res(p);}});await ready(f);await f.state.send();await f.state.history(async()=>({messages:[],audit:[]}));assert.equal(f.state.blocked(),true);assert.equal(f.calls.filter(c=>c.action==='send_confirmed_reply').length,1);});
await check('history reconciles a saved receipt without requesting another provider send',async()=>{
  const f=fixture({transport:(p,v,res)=>{
    if(p.action==='send_confirmed_reply')throw Error('lost');
    if(p.action==='reconcile_reply')return {result:{state:'sent',gmail_message_id:'recovered',gmail_thread_id:'t1'}};
    return res(p);
  }});
  await ready(f);
  await f.state.send();
  await f.state.history(()=>assert.fail('Verified receipt selects the existing sent readback'));
  assert.equal(f.state.get().phase,'sent');
  assert.equal(f.state.get().receipt.messageId,'recovered');
  assert.equal(f.calls.filter(c=>c.action==='send_confirmed_reply').length,1);
  assert.equal(f.calls.find(c=>c.action==='reconcile_reply').lookup_key,f.calls.find(c=>c.action==='send_confirmed_reply').operation_id);
});
await check('pending audit repair survives reload and requires the same accepted receipt',async()=>{
  const storage=memory();
  const first=fixture({storage,transport:(p,v,res)=>{
    if(p.action==='send_confirmed_reply')return {result:{...res(p).result,readback_pending:true}};
    if(p.action==='reconcile_reply')return {result:{state:'sent',gmail_message_id:'sent-fixture',gmail_thread_id:'t1',readback_pending:true}};
    return res(p);
  }});
  await ready(first);
  await first.state.send();
  assert.equal(first.state.get().phase,'sent-unverified');
  let messageId='wrong-message';
  const reloaded=fixture({storage,transport:(p,v,res)=>{
    if(p.action==='reconcile_reply')return {result:{state:'sent',gmail_message_id:messageId,gmail_thread_id:'t1',readback_pending:false}};
    return res(p);
  }});
  await reloaded.state.resumeSent();
  assert.equal(reloaded.state.get().phase,'sent-unverified');
  messageId='sent-fixture';
  await reloaded.state.retrySent();
  assert.equal(reloaded.state.get().phase,'sent');
  assert.deepEqual(reloaded.calls.map(p=>p.action),['reconcile_reply','reconcile_reply']);
  assert.equal(reloaded.calls[0].lookup_key,first.calls.find(p=>p.action==='send_confirmed_reply').operation_id);
});
await check('unavailable persistent lock fails closed',async()=>{const f=fixture({storage:{getItem(){throw Error('disabled');},setItem(){throw Error('disabled');}}});await f.state.open(row());f.state.edit('body','fixture');await f.state.preview();assert.equal(f.state.canSend(),false);assert.equal(f.calls.length,1);});
await check('attachments encode exact base64url and reject empty/count/byte limits',async()=>{const files=[new File([new Uint8Array([251,255,0])],'資料.bin',{type:'application/octet-stream'})];const a=await encodeAttachments(files);assert.equal(a[0].data,'-_8A');assert.equal(a[0].filename,'資料.bin');for(const bad of [[{size:0}],Array(11).fill({size:1}),[{size:3*1024*1024+1}]])await assert.rejects(()=>encodeAttachments(bad));});
console.log(JSON.stringify({scope:'PAUI089_ISOLATED_STATE',passed:checks.length,checks,real_sends:0}));
