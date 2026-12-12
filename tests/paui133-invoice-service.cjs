'use strict';const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');const {setup}=require('./validate-pam-025-direct-confirmation.cjs');const {createService}=require('../api/_pa-commercial.cjs');
async function main(){global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};const f=await setup();try{
 for(const file of ['20261204040858_paui114_preserve_active_confirmation.sql','20261210191538_paui133_payment_basis.sql','20261210195309_paui133_invoice_mail.sql','20261210230214_paui134_invoice_payment_dates.sql','20261211090000_paui132_confirmation_attachments.sql','20261211092000_paui132_claim_confirmation.sql'])await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',file),'utf8'));
 const safeFailure={state:'failed',delivery_state:'failed_before_provider',provider_request_started:false,provider_response_received:false,provider_http_status:null,provider_message_id:null,provider_thread_id:null};
 for(const [job,blocked] of [[{state:'queued'},true],[{state:'processing'},true],[{state:'unknown'},true],
  [safeFailure,false],[{...safeFailure,provider_request_started:true},true],[{state:'sent',delivery_state:'sent'},false],
  [{state:'cancelled',last_error_code:'confirmation_revoked',provider_request_started:true},true]]){
  const row=(await f.db.query("select (($1::jsonb->>'state')='queued' or public.paui114_estimate_delivery_requires_review(jsonb_populate_record(null::pa_commercial_outbox,$1::jsonb))) blocked",[JSON.stringify(job)])).rows[0];
  assert.equal(row.blocked,blocked,JSON.stringify(job));
 }
 const invoice=crypto.randomUUID(),doc=crypto.randomUUID(),hash=crypto.createHash('sha256').update(f.quote).digest('hex');
 await f.db.query('select public.paui133_register_invoice($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[f.actor.id,f.inquiryId,0,crypto.randomUUID(),invoice,doc,'請求.pdf',f.quote.toString('base64'),hash,10000,true,false]);
 await f.db.query("update pa_inquiries set status='cancelled' where id=$1",[f.inquiryId]);
 const fetchImpl=async(url,options={})=>{const u=new URL(url),name=u.pathname.split('/').at(-1);
  if(['paui133_payment_basis','paui133_payment_basis_events','paui133_invoice_revisions','paui134_invoice_date_events','paui132_confirmation_attachments'].includes(name)){
   const params=u.searchParams,caseId=params.get('inquiry_id').slice(3),values=[caseId],where=['inquiry_id=$1'];
   for(const key of ['id','outbox_id'])if(params.has(key)){const value=params.get(key);values.push(value.slice(3));where.push(`${key}${value.startsWith('gt.')?'>':'='}$${values.length}`);}
   const rows=(await f.db.query(`select * from ${name} where ${where.join(' and ')} order by ${name==='paui132_confirmation_attachments'?'position':name==='paui133_payment_basis'?'revision':'id'} limit 100`,values)).rows;
   return new Response(JSON.stringify(rows.map(row=>({...row,...(row.content?{content:'\\x'+Buffer.from(row.content).toString('hex')}: {})}))),{status:200});
  }
  if(name==='paui133_queue_invoice_mail'){
   const args=JSON.parse(options.body),keys=Object.keys(args);const result=(await f.db.query(`select public.${name}(${keys.map((k,i)=>`${k} => $${i+1}`).join(',')}) result`,keys.map(k=>typeof args[k]==='object'?JSON.stringify(args[k]):args[k]))).rows[0].result;
   return new Response(JSON.stringify(result),{status:200});
  }
  return f.fetchImpl(url,options);
 };
 let count=0;const service=createService({fetchImpl,...(process.env.PAUI133_REAL_ADAPTER?{}:{sendTransport:async(job,files,trace)=>{count++;assert.equal(job.job_kind,'invoice');assert.equal(files.length,2);assert.equal(job.recipient,'b@example.invalid');if(process.env.PAUI133_INVOICE_UNKNOWN){trace.provider_response_received=true;trace.provider_http_status=503;throw Error('synthetic provider outcome unknown');}return {gmail_message_id:'invoice_message',gmail_thread_id:'invoice_thread'};}})});
 const input={case_id:f.inquiryId,invoice_id:invoice,recipient:'b@example.invalid',subject:'請求書',body:'請求書です',attachments:[{filename:'資料.txt',mime_type:'text/plain',data:Buffer.from('fixture').toString('base64url')}]};
 const preview=await service.invoiceDraftPreview(input,f.actor);assert.doesNotMatch(preview.body,/確認ページ/u);
 const request={...input,preview_fingerprint:preview.fingerprint,operation_id:crypto.randomUUID()};await assert.rejects(service.queueInvoiceDraftAndSend({...request,subject:'変更'},f.actor),/stale_confirmation_preview/u);
 for(const changed of [{recipient:'other@example.invalid'},{body:'変更した本文'},
  {attachments:[{...input.attachments[0],data:Buffer.from('changed bytes').toString('base64url')}]}])
  await assert.rejects(service.queueInvoiceDraftAndSend({...request,...changed},f.actor),/stale_confirmation_preview/u);
 assert.equal(process.env.PAUI133_REAL_ADAPTER?f.state.sendCount:count,0);
 assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where inquiry_id=$1 and job_kind='invoice'",[f.inquiryId])).rows[0].n,0);
 if(process.env.PAUI133_INVOICE_UNKNOWN){
  await assert.rejects(service.queueInvoiceDraftAndSend(request,f.actor),/synthetic provider outcome unknown/u);
  const jobs=(await f.db.query("select id,state from pa_commercial_outbox where inquiry_id=$1 and job_kind='invoice'",[f.inquiryId])).rows;
  assert.equal(jobs.length,1);assert.equal(jobs[0].state,'unknown');assert.equal(count,1);
  const repeated=await service.queueInvoiceDraftAndSend(request,f.actor);assert.equal(repeated.state,'unknown');assert.equal(repeated.already_committed,true);
  await assert.rejects(service.dispatch({case_id:f.inquiryId,job_id:jobs[0].id},f.actor),/outbox_unknown_requires_reconciliation/u);
  await assert.rejects(service.queueInvoiceDraftAndSend({...request,operation_id:crypto.randomUUID()},f.actor),/delivery_outcome_unresolved|stale_confirmation_preview/u);
  assert.equal(count,1);assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where inquiry_id=$1 and job_kind='invoice'",[f.inquiryId])).rows[0].n,1);
  console.log('PAUI-133 unknown invoice outcome prevents redispatch: PASS');return;
 }
 const sent=await service.queueInvoiceDraftAndSend(request,f.actor);assert.equal(sent.state,'sent');assert.equal(sent.readback_pending,true);
 const again=await service.queueInvoiceDraftAndSend(request,f.actor);assert.equal(again.already_committed,true);assert.equal(again.readback_pending,true);
 assert.equal(process.env.PAUI133_REAL_ADAPTER?f.state.sendCount:count,1);assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers')).rows[0].n,0);
 console.log('PAUI-133 invoice service: PASS');
}finally{await f.db.close();}}main().catch(e=>{console.error(e);process.exitCode=1;});
