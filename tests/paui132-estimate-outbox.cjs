'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {setup}=require('./validate-pam-025-direct-confirmation.cjs');
async function main(){
 global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};
 const f=await setup();
 try {
  const estimate=await f.createEstimate();
  for(const name of ['20261204040858_paui114_preserve_active_confirmation.sql','20261211090000_paui132_confirmation_attachments.sql','20261211092000_paui132_claim_confirmation.sql','20261211114000_paui132_estimate_composer_outbox.sql'])
   await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',name),'utf8'));
  const data=Buffer.from('synthetic reference'),file={filename:'資料.txt',mime_type:'text/plain',size:data.length,sha256:crypto.createHash('sha256').update(data).digest('hex'),data:data.toString('base64')};
  const manifest=[{filename:file.filename,mime_type:file.mime_type,size:file.size,sha256:file.sha256}];
  const binding={delivery_mode:'new_message',purpose:'estimate',actor_id:f.actor.id,estimate_delivery_ids:[],paui132_draft_fingerprint:'a'.repeat(64),paui132_reference_attachments:manifest};
  const rev=(await f.db.query('select revision from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0].revision;
  const operation=crypto.randomUUID(),sql='select public.paui132_queue_estimate_mail($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb) result';
  const args=[f.actor.id,f.inquiryId,estimate.id,rev,operation,'changed@example.invalid','見積のみ','本文',JSON.stringify(binding),JSON.stringify([file])];
  const bad=args.slice();bad[9]=JSON.stringify([{...file,data:Buffer.from('wrong').toString('base64')}]);
  await assert.rejects(f.db.query(sql,bad),/document_identity_mismatch/u);
  assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n,0);
  const queued=(await f.db.query(sql,args)).rows[0].result;
  assert.equal((await f.db.query(sql,args)).rows[0].result.already_committed,true);
  const altered=args.slice();altered[5]='different@example.invalid';
  await assert.rejects(f.db.query(sql,altered),/idempotency_payload_mismatch/u);
  const persisted=(await f.db.query('select recipient,subject,body_text from pa_commercial_outbox where id=$1',[queued.outbox_id])).rows[0];
  assert.deepEqual(persisted,{recipient:args[5],subject:args[6],body_text:args[7]});
  assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n,1);
  const duplicate=args.slice();duplicate[4]=crypto.randomUUID();
  await assert.rejects(f.db.query(sql,duplicate),/stale_confirmation_preview/u);
  assert.equal((await f.db.query('select count(*)::int n from paui132_confirmation_attachments where outbox_id=$1',[queued.outbox_id])).rows[0].n,1);
  const lease=crypto.randomUUID();await f.db.query('select public.pa_v5_outbox_claim($1,$2,$3)',[f.actor.id,queued.outbox_id,lease]);
  await f.db.query("update pa_commercial_outbox set lease_expires_at=lease_expires_at+interval '1 minute' where id=$1 and lease_id=$2",[queued.outbox_id,lease]);
  await assert.rejects(f.db.query('update pa_commercial_outbox set lease_id=$2 where id=$1',[queued.outbox_id,crypto.randomUUID()]),/outbox_unknown_requires_reconciliation/u);
  await f.db.query("update pa_commercial_outbox set state='failed',delivery_state='failed_after_provider_response',provider_request_started=true,provider_response_received=true,provider_http_status=500 where id=$1",[queued.outbox_id]);
  await assert.rejects(f.db.query('select public.pa_v5_outbox_claim($1,$2,$3)',[f.actor.id,queued.outbox_id,crypto.randomUUID()]),/outbox_unknown_requires_reconciliation/u);
  // Set a definitely-not-sent failure only in the isolated fixture.
  await f.db.query("update pa_commercial_outbox set delivery_state='failed_before_provider',provider_request_started=false,provider_response_received=false,provider_http_status=null where id=$1",[queued.outbox_id]);
  const safeLease=crypto.randomUUID();await f.db.query('select public.pa_v5_outbox_claim($1,$2,$3)',[f.actor.id,queued.outbox_id,safeLease]);
  // Synthetic expiry, set only in the isolated fixture so no real waiting or
  // production trigger bypass is involved.
  await f.db.exec('alter table pa_commercial_outbox disable trigger paui132_check_estimate_mail_before_claim');
  await f.db.query("update pa_commercial_outbox set lease_expires_at=now()-interval '1 minute' where id=$1",[queued.outbox_id]);
  await f.db.exec('alter table pa_commercial_outbox enable trigger paui132_check_estimate_mail_before_claim');
  await assert.rejects(f.db.query("update pa_commercial_outbox set lease_expires_at=now()+interval '10 minutes' where id=$1 and lease_id=$2",[queued.outbox_id,safeLease]),/outbox_unknown_requires_reconciliation/u);
  await assert.rejects(f.db.query('select public.pa_v5_outbox_claim($1,$2,$3)',[f.actor.id,queued.outbox_id,crypto.randomUUID()]),/outbox_unknown_requires_reconciliation/u);
  await f.db.query("update pa_commercial_outbox set state='sent',delivery_state='sent' where id=$1",[queued.outbox_id]);
  const stale=args.slice();stale[4]=crypto.randomUUID();await assert.rejects(f.db.query(sql,stale),/stale_confirmation_preview/u);
  const reviewed=stale.slice();reviewed[4]=crypto.randomUUID();reviewed[8]=JSON.stringify({...binding,estimate_delivery_ids:[queued.outbox_id]});
  assert.equal((await f.db.query(sql,reviewed)).rows[0].result.state,'queued');
  assert.equal(f.state.sendCount,0);console.log('PAUI-132 estimate outbox atomicity: PASS');
 }finally{await f.db.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
