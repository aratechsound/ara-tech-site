'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {setup,MODE}=require('./validate-pam-025-direct-confirmation.cjs');
const {decryptSecret}=require('../api/_pa-commercial.cjs');
async function main(){
 global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};const f=await setup();
 try{
  const estimate=await f.createEstimate();
  if(process.env.PAUI133_POST_CONFIRM_CORRECTION==='payment'){
    const preview=await f.service.confirmationPreview({case_id:f.inquiryId,confirmation_mode:MODE},f.actor);
    const issued=await f.service.issueDirectConfirmationAndSend({case_id:f.inquiryId,confirmation_mode:MODE,preview_fingerprint:preview.fingerprint,operation_id:crypto.randomUUID()},f.actor);
    const offer=(await f.db.query('select snapshot_sha256 from pa_contract_offers where id=$1',[issued.id])).rows[0];
    const job=(await f.db.query('select secret_envelope from pa_commercial_outbox where id=$1',[issued.outbox_id])).rows[0];
    await f.contract.accept({token:decryptSecret(job.secret_envelope).split('#')[1],offer_id:issued.id,snapshot_sha256:offer.snapshot_sha256,confirmer_name:'合成担当者',agree:true});
  }
  await f.db.exec("alter table public.pa_inquiries add column case_type text default 'PA_EVENT'");
  await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261210191538_paui133_payment_basis.sql'),'utf8'));
  const grants=(await f.db.query(`select
    has_function_privilege('anon','public.paui133_legacy_evidence_changed()','EXECUTE') as anon_trigger,
    has_function_privilege('authenticated','public.paui133_legacy_evidence_changed()','EXECUTE') as user_trigger,
    has_table_privilege('authenticated','public.paui133_payment_basis_list','SELECT') as user_list,
    has_table_privilege('authenticated','public.paui133_payment_basis_events','INSERT') as user_event_insert,
    has_table_privilege('authenticated','public.paui133_payment_basis','UPDATE') as user_basis_update`)).rows[0];
  assert.deepEqual(grants,{anon_trigger:false,user_trigger:false,user_list:false,user_event_insert:false,user_basis_update:false});
  await f.db.exec('set role authenticated');
  try{await assert.rejects(f.db.query('select public.paui133_legacy_evidence_changed()'),/permission denied/u);}
  finally{await f.db.exec('reset role');}
  const previous=crypto.randomUUID();
  await f.db.query("insert into pa_payment_records(id,inquiry_id,payment_date,amount,payment_method,confirmation_memo,confirmed_by,confirmed_by_label) values($1,$2,'2026-12-01',50000,'cash','fixture partial receipt',$3,'fixture owner')",[previous,f.inquiryId,f.actor.id]);
  const second=crypto.randomUUID(), correction=crypto.randomUUID();
  const secondAmount=process.env.PAUI133_OVERPAY_HISTORY?80000:20000;
  await f.db.query("insert into pa_payment_records(id,inquiry_id,payment_date,amount,payment_method,confirmation_memo,confirmed_by,confirmed_by_label) values($1,$2,'2026-12-02',$4,'bank_transfer','fixture second receipt',$3,'fixture owner')",[second,f.inquiryId,f.actor.id,secondAmount]);
  await f.db.query("insert into pa_payment_adjustments(id,inquiry_id,billing_id,payment_id,delta_minor,reason,operation_id,adjusted_by) values($1,$2,null,$3,-5000,'fixture correction',$4,$5)",[correction,f.inquiryId,previous,crypto.randomUUID(),f.actor.id]);
  const before=(await f.db.query('select * from pa_payment_records where id=$1',[previous])).rows[0];
  const beforeSecond=(await f.db.query('select * from pa_payment_records where id=$1',[second])).rows[0];
  const beforeCorrection=(await f.db.query('select * from pa_payment_adjustments where id=$1',[correction])).rows[0];
  assert.equal((await f.db.query('select count(*)::int n from paui133_legacy_payment_cases where inquiry_id=$1',[f.inquiryId])).rows[0].n,1);
  const quote=(await f.db.query('select document_id,amount_minor from pa_estimate_revisions where id=$1',[estimate.id])).rows[0];
  const select='select public.paui133_select_payment_basis($1,$2,$3,$4,$5,$6,$7,$8,$9) result';
  let chosen;
  if(process.env.PAUI133_PRIOR_PAYMENT_INVOICE){
    const invoice=crypto.randomUUID(),document=crypto.randomUUID();
    const sha=crypto.createHash('sha256').update(f.quote).digest('hex');
    const registered=await f.db.query('select public.paui133_register_invoice($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) result',
      [f.actor.id,f.inquiryId,0,crypto.randomUUID(),invoice,document,'synthetic-invoice.pdf',f.quote.toString('base64'),sha,quote.amount_minor,true,false]);
    chosen=registered.rows[0].result.selected;
  }else chosen=(await f.db.query(select,[f.actor.id,f.inquiryId,0,crypto.randomUUID(),'estimate',estimate.id,quote.document_id,quote.amount_minor,false])).rows[0].result;
  assert.equal(chosen.status,'review');
  if(process.env.PAUI133_OVERPAY_HISTORY||process.env.PAUI133_UNDERPAY_HISTORY){
    const legacyNet=50000+secondAmount-5000;
    assert(process.env.PAUI133_OVERPAY_HISTORY?legacyNet>Number(quote.amount_minor):legacyNet<Number(quote.amount_minor));
    const basis=(await f.db.query('select status,confirmation_event_id from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];
    assert.equal(basis.status,'review');assert.equal(basis.confirmation_event_id,null);
    assert.equal((await f.db.query("select count(*)::int n from paui133_payment_basis_events where inquiry_id=$1 and event_kind='confirmed'",[f.inquiryId])).rows[0].n,0);
    await assert.rejects(f.db.query('select public.paui133_confirm_payment($1,$2,$3,$4,$5,$6,$7)',[f.actor.id,f.inquiryId,1,crypto.randomUUID(),'cash',null,null]),/payment_confirmation_review_required/u);
    await f.db.query("insert into pa_case_mail_attention(inquiry_id,attention_state) values($1,'handled') on conflict (inquiry_id) do update set attention_state='handled'",[f.inquiryId]);
    const close='select public.paui133_close_business_case($1,$2,$3,$4,$5,$6)';
    await assert.rejects(f.db.query(close,[f.actor.id,f.inquiryId,1,crypto.randomUUID(),'completed',null]),/payment_confirmation_review_required/u);
    await f.db.query("update pa_inquiries set status='cancelled' where id=$1",[f.inquiryId]);
    await assert.rejects(f.db.query(close,[f.actor.id,f.inquiryId,1,crypto.randomUUID(),'cancelled',null]),/payment_confirmation_review_required/u);
    assert.deepEqual((await f.db.query('select * from pa_payment_records where id=$1',[previous])).rows[0],before);
    assert.deepEqual((await f.db.query('select * from pa_payment_records where id=$1',[second])).rows[0],beforeSecond);
    assert.deepEqual((await f.db.query('select * from pa_payment_adjustments where id=$1',[correction])).rows[0],beforeCorrection);
    assert.equal((await f.db.query('select count(*)::int n from pa_payment_records where inquiry_id=$1',[f.inquiryId])).rows[0].n,2);
    assert.equal((await f.db.query('select count(*)::int n from pa_payment_adjustments where inquiry_id=$1',[f.inquiryId])).rows[0].n,1);
    console.log(`PAUI-133 ${process.env.PAUI133_OVERPAY_HISTORY?'overpayment':'underpayment'} without resolution remains review: PASS`);return;
  }
  const confirm='select public.paui133_confirm_payment($1,$2,$3,$4,$5,$6,$7)';
  await assert.rejects(f.db.query(confirm,[f.actor.id,f.inquiryId,1,crypto.randomUUID(),'cash',null,null]),/payment_confirmation_review_required/u);
  assert.deepEqual((await f.db.query('select * from pa_payment_records where id=$1',[previous])).rows[0],before);
  assert.deepEqual((await f.db.query('select * from pa_payment_records where id=$1',[second])).rows[0],beforeSecond);
  assert.deepEqual((await f.db.query('select * from pa_payment_adjustments where id=$1',[correction])).rows[0],beforeCorrection);
  assert.equal((await f.db.query('select count(*)::int n from pa_payment_records where inquiry_id=$1',[f.inquiryId])).rows[0].n,2);
  await assert.rejects(f.db.query('update pa_payment_adjustments set delta_minor=-10000 where id=$1',[correction]),/immutable|append.only/i);
  const op=crypto.randomUUID(),review='合成の旧入金二件と訂正を確認';
  const confirmed=(await f.db.query(confirm,[f.actor.id,f.inquiryId,1,op,'bank_transfer',null,review])).rows[0].paui133_confirm_payment;
  assert.equal(confirmed.status,'confirmed');assert.equal(confirmed.revision,2);
  if(process.env.PAUI133_POST_CONFIRM_CORRECTION){
    if(process.env.PAUI133_LATE_AFTER_CLOSE){
      await f.db.query("insert into pa_case_mail_attention(inquiry_id,attention_state) values($1,'handled') on conflict(inquiry_id) do update set attention_state='handled'",[f.inquiryId]);
      await f.db.query('select public.paui133_close_business_case($1,$2,$3,$4,$5,$6)',[f.actor.id,f.inquiryId,2,crypto.randomUUID(),'completed',null]);
      assert.equal((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'closed');
    }
    await f.db.exec('begin');
    await f.db.query("select public.pa_v5_adjust_payment($1,$2,null,$3,$4,-1000,'fixture rollback')",[f.actor.id,f.inquiryId,previous,crypto.randomUUID()]);
    assert.equal((await f.db.query('select status from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0].status,'review');
    await f.db.exec('rollback');
    const rolledBack=(await f.db.query('select status,revision from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];
    assert.equal(rolledBack.status,'confirmed');assert.equal(Number(rolledBack.revision),2);
    const laterOperation=crypto.randomUUID();
    if(process.env.PAUI133_POST_CONFIRM_CORRECTION==='payment'){
      const args=[f.actor.id,f.inquiryId,laterOperation];
      await f.db.query("select public.pa_v5_record_prepayment($1,$2,$3,'2026-12-02',1000,'cash','fixture later receipt')",args);
      await f.db.query("select public.pa_v5_record_prepayment($1,$2,$3,'2026-12-02',1000,'cash','fixture later receipt')",args);
    }else{
      const args=[f.actor.id,f.inquiryId,previous,laterOperation];
      await f.db.query("select public.pa_v5_adjust_payment($1,$2,null,$3,$4,-10000,'fixture later correction')",args);
      await f.db.query("select public.pa_v5_adjust_payment($1,$2,null,$3,$4,-10000,'fixture later correction')",args);
    }
    await f.db.query("insert into pa_case_mail_attention(inquiry_id,attention_state) values($1,'handled') on conflict(inquiry_id) do update set attention_state='handled'",[f.inquiryId]);
    const updated=(await f.db.query('select revision,status,confirmation_event_id from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];
    assert.equal(Number(updated.revision),3);assert.equal(updated.status,'review');assert.equal(updated.confirmation_event_id,null);
    assert.equal((await f.db.query("select count(*)::int n from paui133_payment_basis_events where inquiry_id=$1 and event_kind='legacy_evidence_changed'",[f.inquiryId])).rows[0].n,1);
    if(process.env.PAUI133_LATE_AFTER_CLOSE){
      assert.equal((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'closed');
      assert.equal((await f.db.query('select count(*)::int n from pa_payment_adjustments where inquiry_id=$1',[f.inquiryId])).rows[0].n,2);
      const {paymentAttention,filterCases}=await import('../pa-ui/js/model.mjs');
      const model={id:f.inquiryId,status:'closed',case_type:'PA_EVENT',commercialSummary:{payment_status:updated.status}};
      assert.equal(paymentAttention(model).needsReview,true);
      assert.equal(filterCases([model],{review:'active'}).length,1);
      assert.equal(filterCases([model],{review:'action'}).length,1);
      console.log('PAUI-133 completed work retained, later correction requires review: PASS');return;
    }
    await assert.rejects(f.db.query('select public.paui133_close_business_case($1,$2,$3,$4,$5,$6)',[f.actor.id,f.inquiryId,2,crypto.randomUUID(),'completed',null]),/payment_basis_changed/u);
    await assert.rejects(f.db.query('select public.paui133_close_business_case($1,$2,$3,$4,$5,$6)',[f.actor.id,f.inquiryId,3,crypto.randomUUID(),'completed',null]),/payment_confirmation_review_required/u);
    console.log('PAUI-133 later correction blocks closure: PASS');return;
  }
  assert.equal((await f.db.query(confirm,[f.actor.id,f.inquiryId,1,op,'bank_transfer',null,review])).rows[0].paui133_confirm_payment.already_committed,true);
  await assert.rejects(f.db.query(confirm,[f.actor.id,f.inquiryId,1,op,'cash',null,review]),/idempotency_payload_mismatch/u);
  const events=(await f.db.query('select event_kind,reason from paui133_payment_basis_events where inquiry_id=$1 order by revision',[f.inquiryId])).rows;
  assert.equal(events.at(-1).event_kind,'confirmed');assert.equal(events.at(-1).reason,review);
  assert.deepEqual((await f.db.query('select * from pa_payment_records where id=$1',[previous])).rows[0],before);
  assert.deepEqual((await f.db.query('select * from pa_payment_records where id=$1',[second])).rows[0],beforeSecond);
  assert.deepEqual((await f.db.query('select * from pa_payment_adjustments where id=$1',[correction])).rows[0],beforeCorrection);
  assert.equal((await f.db.query('select count(*)::int n from pa_payment_records where inquiry_id=$1',[f.inquiryId])).rows[0].n,2);
  console.log('PAUI-133 existing multiple payments and correction remain unchanged and review: PASS');
 }finally{await f.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
