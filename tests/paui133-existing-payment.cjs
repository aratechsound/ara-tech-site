'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {setup}=require('./validate-pam-025-direct-confirmation.cjs');
async function main(){
 global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};const f=await setup();
 try{
  const estimate=await f.createEstimate();
  await f.db.exec("alter table public.pa_inquiries add column case_type text default 'PA_EVENT'");
  await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261210191538_paui133_payment_basis.sql'),'utf8'));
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
  const chosen=(await f.db.query(select,[f.actor.id,f.inquiryId,0,crypto.randomUUID(),'estimate',estimate.id,quote.document_id,quote.amount_minor,false])).rows[0].result;
  assert.equal(chosen.status,'review');
  if(process.env.PAUI133_OVERPAY_HISTORY){
    assert(50000+secondAmount-5000>Number(quote.amount_minor));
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
    console.log('PAUI-133 overpayment without resolution remains review: PASS');return;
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
