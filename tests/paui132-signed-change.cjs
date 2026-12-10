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
  for(const name of ['20261204041245_paui114_change_agreement_settlement.sql','20261211100000_paui132_signed_changes.sql','20261211101000_paui132_billing_adjustments.sql','20261211102000_paui132_close_adjusted_billing.sql','20261204034220_paui114_desk_commercial_summary.sql','20261211103000_paui132_billing_summary.sql','20261211104000_paui132_refunds.sql','20261211105000_paui132_refund_readback.sql','20261211110000_paui132_cancellation_settlement.sql','20261211111000_paui132_cancellation_accounting.sql'])
   await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',name),'utf8'));
  for(const name of ['20261204035704_paui114_paid_case_reopen.sql','20261211112000_paui132_reopen_cancelled_close.sql','20261211113000_paui132_payment_adjustment_guard.sql'])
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
  const state=(await f.db.query('select * from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0];
  const settled=(await f.db.query('select public.pa_v5_confirm_fulfillment_and_settlement($1,$2,$3,$4,$5,$6,$7::jsonb) result',
    [f.actor.id,f.inquiryId,state.revision,crypto.randomUUID(),100000,false,JSON.stringify({source:'fixture'})])).rows[0].result;
  assert.equal(settled.final_settlement_minor,100000);
  assert.equal((await f.db.query('select snapshot_sha256 from pa_contracts where id=$1',[issued.id])).rows[0].snapshot_sha256,original);
  assert.equal((await f.db.query('select amount_minor from pa_estimate_revisions where id=$1',[estimate.id])).rows[0].amount_minor,110000);
  if(process.env.PAUI132_CANCEL_NO_BILL){
    await f.service.recordPrepayment({case_id:f.inquiryId,operation_id:crypto.randomUUID(),payment_date:'2020-01-01',amount_minor:30000,payment_method:'cash',memo:'fixture'},f.actor);
    await f.db.query("update pa_inquiries set status='cancelled' where id=$1",[f.inquiryId]);
    const evidence=JSON.stringify({source:'signed_document',reference:'合成の精算合意'});
    const c=(await f.db.query('select public.paui132_record_cancellation_settlement($1,$2,$3,$4,$5,$6,$7::jsonb) result',
      [f.actor.id,f.inquiryId,issued.id,await revision(),crypto.randomUUID(),20000,evidence])).rows[0].result;
    assert.equal(c.billing_delta_minor,null);
    const newBill=await f.service.createBilling({case_id:f.inquiryId,expected_revision:await revision(),operation_id:crypto.randomUUID(),contract_id:issued.id,
      estimate_revision_id:estimate.id,amount_minor:20000,invoice_policy:'no_separate_invoice',due_date:null,due_basis:{status:'unconfirmed'},agreement_evidence:{source:'fixture'}},f.actor);
    assert.equal((await f.db.query('select sum(amount)::int n from pa_payment_records where billing_id=$1',[newBill.id])).rows[0].n,30000);
    await f.db.query('select public.paui132_record_refund($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [f.actor.id,f.inquiryId,newBill.id,await revision(),crypto.randomUUID(),10000,'2020-01-01','cash','合成返金']);
    const closed=(await f.db.query('select public.pa_v5_payment_and_close($1,$2,$3,$4,$5,$6,$7,$8,$9) result',
      [f.actor.id,f.inquiryId,newBill.id,await revision(),crypto.randomUUID(),null,0,null,'fixture'])).rows[0].result;
    assert.equal(closed.state,'closed');
    const reopened=(await f.db.query('select public.paui114_reopen_paid_case($1,$2,$3,$4,$5,$6) result',
      [f.actor.id,f.inquiryId,newBill.id,await revision(),crypto.randomUUID(),'合成の訂正再開'])).rows[0].result;
    assert.equal(reopened.state,'reopened');
    assert.equal((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'cancelled');
    console.log('PAUI-132 cancellation before billing: PASS');return;
  }
  const billing=await f.service.createBilling({case_id:f.inquiryId,expected_revision:await revision(),operation_id:crypto.randomUUID(),contract_id:issued.id,
    estimate_revision_id:estimate.id,amount_minor:100000,invoice_policy:'no_separate_invoice',due_date:null,due_basis:{status:'unconfirmed'},agreement_evidence:{source:'fixture'}},f.actor);
  await f.service.recordPayment({case_id:f.inquiryId,billing_id:billing.id,operation_id:crypto.randomUUID(),payment_date:'2026-12-11',amount_minor:30000,payment_method:'cash',memo:'fixture'},f.actor);
  if(process.env.PAUI132_CANCELLATION_TEST){
    await f.db.query("update pa_inquiries set status='cancelled' where id=$1",[f.inquiryId]);
    const operation=crypto.randomUUID(),rev=await revision(), evidence=JSON.stringify({source:'contract_terms',reference:'合成の中止日と合意条件を確認'});
    const cancel=()=>f.db.query('select public.paui132_record_cancellation_settlement($1,$2,$3,$4,$5,$6,$7::jsonb) result',
      [f.actor.id,f.inquiryId,issued.id,rev,operation,20000,evidence]);
    const cancellation=(await cancel()).rows[0].result;assert.equal(cancellation.fee_minor,20000);assert.equal(cancellation.billing_delta_minor,-80000);
    assert.equal((await cancel()).rows[0].result.already_committed,true);
    const stateAfter=(await f.db.query('select fulfillment_state,settlement_state,final_settlement_minor from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0];
    assert.equal(stateAfter.fulfillment_state,'cancelled');assert.equal(stateAfter.settlement_state,'confirmed');assert.equal(stateAfter.final_settlement_minor,20000);
    assert.equal((await f.db.query('select amount_minor from pa_billings where id=$1',[billing.id])).rows[0].amount_minor,100000);
    assert.equal((await f.db.query('select sum(amount)::int n from pa_payment_records where billing_id=$1',[billing.id])).rows[0].n,30000);
    assert.equal((await f.db.query('select snapshot_sha256 from pa_contracts where id=$1',[issued.id])).rows[0].snapshot_sha256,original);
    assert.equal(Number((await f.db.query('select balance_minor from paui114_desk_commercial_summary where inquiry_id=$1',[f.inquiryId])).rows[0].balance_minor),-10000);
    await assert.rejects(f.db.query('select public.pa_v5_confirm_fulfillment_and_settlement($1,$2,$3,$4,$5,$6,$7::jsonb)',
      [f.actor.id,f.inquiryId,await revision(),crypto.randomUUID(),100000,false,'{}']),/cancellation_settlement_immutable/u);
    await f.db.query('select public.paui132_record_refund($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [f.actor.id,f.inquiryId,billing.id,await revision(),crypto.randomUUID(),10000,'2020-01-01','cash','合成返金']);
    assert.equal(Number((await f.db.query('select balance_minor from paui114_desk_commercial_summary where inquiry_id=$1',[f.inquiryId])).rows[0].balance_minor),0);
    const cancelledClose=(await f.db.query('select public.pa_v5_payment_and_close($1,$2,$3,$4,$5,$6,$7,$8,$9) result',
      [f.actor.id,f.inquiryId,billing.id,await revision(),crypto.randomUUID(),null,0,null,'合成記録'])).rows[0].result;
    assert.equal(cancelledClose.state,'closed');
    assert.equal((await f.db.query('select close_reason from pa_case_progress where inquiry_id=$1',[f.inquiryId])).rows[0].close_reason,'cancelled');
    const paymentId=(await f.db.query('select id from pa_payment_records where billing_id=$1',[billing.id])).rows[0].id;
    await assert.rejects(f.db.query('select public.pa_v5_adjust_payment($1,$2,$3,$4,$5,$6,$7)',
      [f.actor.id,f.inquiryId,billing.id,paymentId,crypto.randomUUID(),-5000,'合成の誤入金訂正']),/case_unavailable/u);
    const reopened=(await f.db.query('select public.paui114_reopen_paid_case($1,$2,$3,$4,$5,$6) result',
      [f.actor.id,f.inquiryId,billing.id,await revision(),crypto.randomUUID(),'合成の入金訂正'])).rows[0].result;
    assert.equal(reopened.state,'reopened');
    assert.equal((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'cancelled');
    assert.equal((await f.db.query('select state from pa_billings where id=$1',[billing.id])).rows[0].state,'open');
    await assert.rejects(f.db.query('select public.pa_v5_adjust_payment($1,$2,$3,$4,$5,$6,$7)',
      [f.actor.id,f.inquiryId,billing.id,paymentId,crypto.randomUUID(),-30001,'合成の過大訂正']),/invalid_payment_adjustment/u);
    await f.db.query('select public.pa_v5_adjust_payment($1,$2,$3,$4,$5,$6,$7)',
      [f.actor.id,f.inquiryId,billing.id,paymentId,crypto.randomUUID(),-5000,'合成の誤入金訂正']);
    assert.equal(Number((await f.db.query('select balance_minor from paui114_desk_commercial_summary where inquiry_id=$1',[f.inquiryId])).rows[0].balance_minor),5000);
    await assert.rejects(f.db.query('select public.pa_v5_payment_and_close($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [f.actor.id,f.inquiryId,billing.id,await revision(),crypto.randomUUID(),null,0,null,'fixture']),/payment_balance_not_zero/u);
    const reclosed=(await f.db.query('select public.pa_v5_payment_and_close($1,$2,$3,$4,$5,$6,$7,$8,$9) result',
      [f.actor.id,f.inquiryId,billing.id,await revision(),crypto.randomUUID(),'2020-01-01',5000,'cash','合成追加入金'])).rows[0].result;
    assert.equal(reclosed.state,'closed');
    assert.equal((await f.db.query('select close_reason from pa_case_progress where inquiry_id=$1',[f.inquiryId])).rows[0].close_reason,'cancelled');
    assert.equal((await f.db.query('select snapshot_sha256 from pa_contracts where id=$1',[issued.id])).rows[0].snapshot_sha256,original);
    console.log('PAUI-132 cancellation settlement: PASS');return;
  }
  const queuedInvoice=crypto.randomUUID();
  await f.db.query("insert into pa_commercial_outbox(id,inquiry_id,operation_id,job_kind,aggregate_id,recipient,subject,body_text,reply_binding) values($1,$2,$3,'invoice',$4,'customer@example.invalid','fixture','fixture','{}'::jsonb)",[queuedInvoice,f.inquiryId,crypto.randomUUID(),billing.id]);
  await assert.rejects(proposal(20000),/delivery_outcome_unresolved/u);
  await f.db.query("update pa_commercial_outbox set state='cancelled' where id=$1",[queuedInvoice]);
  await assert.rejects(f.db.query('select public.paui132_apply_billing_change($1,$2,$3,$4,$5,$6,$7::jsonb)',
    [f.actor.id,f.inquiryId,billing.id,negative.id,await revision(),crypto.randomUUID(),JSON.stringify({source:'customer_email',reference:'fixture'})]),/change_not_agreeable/u);
  const delta=process.env.PAUI132_REFUND_TEST?-90000:20000;
  const expected=100000+delta;
  const addition=await proposal(delta);await agree(addition);
  const fetchImpl=async(url,options={})=>{
    const u=new URL(url);
    if(u.pathname.endsWith('/paui132_billing_adjustments')||u.pathname.endsWith('/paui132_refunds')){
      const cursor=u.searchParams.get('id');
      const table=u.pathname.endsWith('/paui132_refunds')?'paui132_refunds':'paui132_billing_adjustments';
      const rows=(await f.db.query('select * from '+table+' where inquiry_id=$1'+(cursor?' and id>$2':'')+' order by id',
        [u.searchParams.get('inquiry_id').slice(3),...(cursor?[cursor.slice(3)]:[])])).rows;
      return new Response(JSON.stringify(rows),{status:200});
    }
    if(u.pathname.endsWith('/rpc/paui132_apply_billing_change')||u.pathname.endsWith('/rpc/paui132_record_refund')){
      const args=JSON.parse(options.body),keys=Object.keys(args);
      const fn=u.pathname.endsWith('/paui132_record_refund')?'paui132_record_refund':'paui132_apply_billing_change';
      const rows=await f.db.query(`select public.${fn}(${keys.map((key,i)=>`${key} => $${i+1}`).join(',')}) result`,keys.map(key=>typeof args[key]==='object'?JSON.stringify(args[key]):args[key]));
      return new Response(JSON.stringify(rows.rows[0].result),{status:200});
    }
    return f.fetchImpl(url,options);
  };
  const service=createService({fetchImpl});
  const applyOp=crypto.randomUUID(), evidence=JSON.stringify({source:'customer_email',reference:'請求変更の合意記録'});
  const revisionForApply=await revision();
  const apply=()=>service.applyBillingChange({case_id:f.inquiryId,billing_id:billing.id,change_order_id:addition.id,expected_revision:Number(revisionForApply),operation_id:applyOp,evidence:JSON.parse(evidence)},f.actor);
  assert.equal((await apply()).effective_amount_minor,expected);
  assert.equal((await apply()).already_committed,true);
  await assert.rejects(f.db.query('select public.paui132_apply_billing_change($1,$2,$3,$4,$5,$6,$7::jsonb)',
    [f.actor.id,f.inquiryId,billing.id,addition.id,await revision(),crypto.randomUUID(),evidence]),/change_already_agreed/u);
  assert.equal((await f.db.query('select amount_minor from pa_billings where id=$1',[billing.id])).rows[0].amount_minor,100000);
  assert.equal((await f.db.query('select sum(amount)::int n from pa_payment_records where billing_id=$1',[billing.id])).rows[0].n,30000);
  const summary=(await f.db.query('select amount_minor,paid_minor,balance_minor from paui114_desk_commercial_summary where inquiry_id=$1',[f.inquiryId])).rows[0];
  assert.equal(Number(summary.amount_minor),100000);assert.equal(Number(summary.paid_minor),30000);assert.equal(Number(summary.balance_minor),expected-30000);
  const readback=await service.snapshot(f.inquiryId);assert.equal(readback.billing_adjustments.length,1);assert.equal(Number(readback.billing_adjustments[0].delta_minor),delta);
  await f.db.query('select public.pa_v5_confirm_fulfillment_and_settlement($1,$2,$3,$4,$5,$6,$7::jsonb)',
    [f.actor.id,f.inquiryId,await revision(),crypto.randomUUID(),expected,false,JSON.stringify({source:'fixture'})]);
  if(process.env.PAUI132_REFUND_TEST){
    const refund={case_id:f.inquiryId,billing_id:billing.id,expected_revision:Number(await revision()),operation_id:crypto.randomUUID(),amount_minor:20000,refund_date:'2020-01-01',method:'cash',evidence:'返金済みの合成記録'};
    await assert.rejects(service.recordRefund({...refund,amount_minor:20001},f.actor),/refund_exceeds_overpayment/u);
    assert.equal((await service.recordRefund(refund,f.actor)).already_committed,false);
    assert.equal((await service.recordRefund(refund,f.actor)).already_committed,true);
    const after=await service.snapshot(f.inquiryId);assert.equal(after.refunds.length,1);assert.equal(Number(after.refunds[0].amount_minor),20000);
    const refreshed=(await f.db.query('select paid_minor,balance_minor from paui114_desk_commercial_summary where inquiry_id=$1',[f.inquiryId])).rows[0];
    assert.equal(Number(refreshed.paid_minor),10000);assert.equal(Number(refreshed.balance_minor),0);
  }
  const close=(await f.db.query('select public.pa_v5_payment_and_close($1,$2,$3,$4,$5,$6,$7,$8,$9) result',
    [f.actor.id,f.inquiryId,billing.id,await revision(),crypto.randomUUID(),'2020-01-01',process.env.PAUI132_REFUND_TEST?0:90000,'cash','fixture'])).rows[0].result;
  assert.equal(close.state,'closed');
  assert.equal(f.state.sendCount,0);
  console.log('PAUI-132 signed changes: PASS');
 }finally{await f.db.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
