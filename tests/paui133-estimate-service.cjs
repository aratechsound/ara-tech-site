'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {setup}=require('./validate-pam-025-direct-confirmation.cjs');
const {createService}=require('../api/_pa-commercial.cjs');
async function main(){
 global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};const f=await setup();
 try{
  await f.createEstimate();
  for(const file of ['20261204040858_paui114_preserve_active_confirmation.sql','20261211090000_paui132_confirmation_attachments.sql','20261211092000_paui132_claim_confirmation.sql','20261211114000_paui132_estimate_composer_outbox.sql'])
   await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',file),'utf8'));
  let rawMessage=null,links=[],indexed=[];
  const fetchImpl=async(url,options={})=>{
   const u=new URL(url);
   if(process.env.PAUI133_PROJECTION&&u.host==='gmail.googleapis.com'&&u.pathname.endsWith('/messages/fixture-message'))return new Response(JSON.stringify(rawMessage),{status:200});
   if(process.env.PAUI133_PROJECTION&&u.pathname.endsWith('/pa_gmail_thread_links')&&(u.searchParams.get('gmail_thread_id')==='eq.fixture-thread'||options.method==='POST')){
    if(options.method==='POST'){const row=JSON.parse(options.body);links=[row];return new Response(JSON.stringify([row]),{status:200});}
    return new Response(JSON.stringify(links),{status:200});
   }
   if(process.env.PAUI133_PROJECTION&&u.pathname.endsWith('/pa_gmail_message_index')&&(u.searchParams.get('gmail_message_id')?.includes('fixture-message')||options.method==='POST')){
    if(options.method==='POST'){const row=JSON.parse(options.body);indexed=[row];return new Response(JSON.stringify([row]),{status:200});}
    return new Response(JSON.stringify(indexed),{status:200});
   }
   if(u.pathname.endsWith('/paui132_confirmation_attachments')){
    const rows=(await f.db.query('select position,filename,mime_type,content,sha256 from paui132_confirmation_attachments where outbox_id=$1 and inquiry_id=$2 order by position',[u.searchParams.get('outbox_id').slice(3),u.searchParams.get('inquiry_id').slice(3)])).rows;
    return new Response(JSON.stringify(rows.map(row=>({...row,content:'\\x'+Buffer.from(row.content).toString('hex')}))),{status:200});
   }
   if(u.pathname.endsWith('/rpc/paui132_queue_estimate_mail')){
    const args=JSON.parse(options.body),keys=Object.keys(args),sql=`select public.paui132_queue_estimate_mail(${keys.map((key,i)=>`${key} => $${i+1}`).join(',')}) result`;
    const values=keys.map(key=>typeof args[key]==='object'?JSON.stringify(args[key]):args[key]);
    const result=(await f.db.query(sql,values)).rows[0].result;return new Response(JSON.stringify(result),{status:200});
   }
   return f.fetchImpl(url,options);
  };
  let count=0;const service=createService({fetchImpl,sendTransport:async(job,files)=>{
   count++;assert.equal(job.recipient,'b@example.invalid');assert.equal(job.reply_binding.purpose,'estimate');
   assert.equal(files.length,2);assert.equal(files[1].filename,'資料.txt');assert.doesNotMatch(job.body_text,/CONFIRMATION_URL/u);
   if(process.env.PAUI133_PROJECTION){
    const rfc=`<pa-once-${crypto.createHash('sha256').update(`paui132:${job.id}`).digest('hex')}@ara-tech.cc>`;
    rawMessage={id:'fixture-message',threadId:'fixture-thread',labelIds:['SENT'],internalDate:'1788254400000',payload:{mimeType:'multipart/mixed',headers:[
      {name:'From',value:'aratechsound@gmail.com'},{name:'To',value:job.recipient},{name:'Subject',value:job.subject},{name:'Message-ID',value:rfc}],parts:[
      {mimeType:'text/plain',body:{data:Buffer.from(job.body_text).toString('base64url')}},
      ...files.map((file,index)=>({mimeType:file.mime_type,filename:'provider-'+index,partId:String(index+1),body:{data:file.data,size:Buffer.from(file.data,'base64url').length}}))]}};
    if(process.env.PAUI133_PROJECTION_CORRUPT)rawMessage.payload.parts[1].body.data=Buffer.from('wrong').toString('base64url');
   }
   return {gmail_message_id:'fixture-message',gmail_thread_id:'fixture-thread'};
  }});
  const input={case_id:f.inquiryId,recipient:'b@example.invalid',subject:'見積',body:'見積です',attachments:[{filename:'資料.txt',mime_type:'text/plain',data:Buffer.from('reference').toString('base64url')}]};
  const preview=await service.estimateDraftPreview(input,f.actor);
  assert.doesNotMatch(preview.body,/確認ページ/u);
  const request={...input,preview_fingerprint:preview.fingerprint,operation_id:crypto.randomUUID()};
  const competing=process.env.PAUI133_ESTIMATE_STALE_COMPETITOR?{...request,operation_id:crypto.randomUUID()}:null;
  await assert.rejects(service.queueEstimateDraftAndSend({...request,subject:'変更'},f.actor),/stale_confirmation_preview/u);
  for(const changed of [{recipient:'other@example.invalid'},{body:'変更した本文'},
    {attachments:[{...input.attachments[0],data:Buffer.from('changed bytes').toString('base64url')}]}])
   await assert.rejects(service.queueEstimateDraftAndSend({...request,...changed},f.actor),/stale_confirmation_preview/u);
  assert.equal(count,0);
  assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where inquiry_id=$1 and job_kind='estimate'",[f.inquiryId])).rows[0].n,0);
  const result=await service.queueEstimateDraftAndSend(request,f.actor);assert.equal(result.state,'sent');assert.equal(count,1);
  if(competing){
   await assert.rejects(service.queueEstimateDraftAndSend(competing,f.actor),/stale_confirmation_preview/u);
   assert.equal(count,1);assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where inquiry_id=$1 and job_kind='estimate'",[f.inquiryId])).rows[0].n,1);
   const updated=await service.estimateDraftPreview(input,f.actor);
   const deliberate=await service.queueEstimateDraftAndSend({...input,preview_fingerprint:updated.fingerprint,operation_id:crypto.randomUUID()},f.actor);
   assert.equal(deliberate.state,'sent');assert.equal(count,2);
   console.log('PAUI-133 stale competing estimate preview: PASS');return;
  }
  if(process.env.PAUI133_PROJECTION){
   if(process.env.PAUI133_PROJECTION_CORRUPT){assert.equal(result.readback_pending,true);assert.equal(indexed.length,0);assert.equal(links.length,0);}
   else {assert.equal(result.readback_pending,false);assert.equal(indexed.length,1);assert.equal(indexed[0].inquiry_id,f.inquiryId);
    assert.deepEqual(indexed[0].attachment_metadata.map(x=>x.original_filename),['見積書 2026.10.18 龍姫湖まつり（正式原本）.pdf','資料.txt']);assert.equal(links[0].inquiry_id,f.inquiryId);}
  }
  const again=await service.queueEstimateDraftAndSend(request,f.actor);assert.equal(again.already_committed,true);assert.equal(count,1);
  if(process.env.PAUI133_PROJECTION)assert.equal(again.readback_pending,Boolean(process.env.PAUI133_PROJECTION_CORRUPT));
  await assert.rejects(service.queueEstimateDraftAndSend({...request,body:'変更'},f.actor),/idempotency_payload_mismatch/u);
  assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers')).rows[0].n,0);
  console.log('PAUI-133 estimate service: PASS');
 }finally{await f.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
