'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {setup,MODE}=require('./validate-pam-025-direct-confirmation.cjs');
const {sha}=require('../api/_pa-contract-pdf.cjs');
const {createService}=require('../api/_pa-commercial.cjs');
async function main(){
 global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};
 const f=await setup();
 try{
  await f.db.exec("alter table public.pa_inquiries add column case_type text default 'PA_EVENT'");
  await f.db.exec('alter table public.pa_inquiries add column schedule_result_delivery_id uuid');
  for(const name of ['20261204041245_paui114_change_agreement_settlement.sql','20261211100000_paui132_signed_changes.sql'])
   await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',name),'utf8'));
  const estimate=await f.createEstimate(),preview=await f.service.confirmationPreview({case_id:f.inquiryId,confirmation_mode:MODE},f.actor);
  const issued=await f.service.issueConfirmation({case_id:f.inquiryId,confirmation_mode:MODE,preview_fingerprint:preview.fingerprint,operation_id:crypto.randomUUID()},f.actor);
  const offer=(await f.db.query('select snapshot_sha256 from pa_contract_offers where id=$1',[issued.id])).rows[0];
  const token=issued.secret_url_returned_once.split('#')[1];
  await f.db.query('select public.pa_contract_accept($1,$2,$3,$4,$5)',[sha(token),issued.id,offer.snapshot_sha256,'検証担当',true]);
  const original=(await f.db.query('select snapshot_sha256 from pa_contracts where id=$1',[issued.id])).rows[0].snapshot_sha256;
  const revision=async()=>(await f.db.query('select revision from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0].revision;
  const proposal=async amount=>{
    const args={p_actor:f.actor.id,p_case:f.inquiryId,p_expected_revision:await revision(),p_operation:crypto.randomUUID(),p_contract:issued.id,
      p_estimate:crypto.randomUUID(),p_document:crypto.randomUUID(),p_filename:'変更提案.pdf',p_content_base64:f.quote.toString('base64'),p_sha256:sha(f.quote),
      p_amount_minor:amount,p_currency:'JPY',p_tax_basis:'tax_included',p_conditions:JSON.stringify({summary:'検証変更'}),p_recipient:'customer@example.invalid',p_subject:'変更案',p_body:'変更案',p_reply_binding:'{}'};
    const keys=Object.keys(args);return (await f.db.query(`select public.pa_v5_create_change_proposal(${keys.map((key,i)=>`${key} => $${i+1}`).join(',')}) result`,Object.values(args))).rows[0].result;
  };
  const agree=async p=>{
    // Synthetic provider evidence only; the test does not call Gmail.
    await f.db.query("update pa_commercial_outbox set state='sent',provider_message_id='fixture',provider_thread_id='fixture_thread' where id=$1",[p.outbox_id]);
    return (await f.db.query('select public.pa_v5_record_change_agreement($1,$2,$3,$4,$5,$6::jsonb) result',
      [f.actor.id,f.inquiryId,p.id,await revision(),crypto.randomUUID(),JSON.stringify({source:'customer_email',reference:'合成記録'})])).rows[0].result;
  };
  const zero=await proposal(0);assert.equal((await agree(zero)).agreed_amount_minor,0);
  await assert.rejects(proposal(-110001),/invalid_change_proposal/u);
  const negative=await proposal(-10000);assert.equal((await agree(negative)).agreed_amount_minor,-10000);
  const positive=await proposal(10000);assert.equal((await agree(positive)).agreed_amount_minor,10000);
  assert.equal((await f.db.query('select snapshot_sha256 from pa_contracts where id=$1',[issued.id])).rows[0].snapshot_sha256,original);
  assert.equal((await f.db.query('select amount_minor from pa_estimate_revisions where id=$1',[estimate.id])).rows[0].amount_minor,110000);
  assert.equal((await f.db.query('select count(*)::int n from pa_contracts where inquiry_id=$1',[f.inquiryId])).rows[0].n,1);
  console.log('PAUI-133 signed change isolated candidate: PASS');
 }finally{await f.db.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
