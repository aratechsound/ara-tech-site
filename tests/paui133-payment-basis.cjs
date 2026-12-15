'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {setup}=require('./validate-pam-025-direct-confirmation.cjs');
async function main(){
 global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};const f=await setup();
 try{
  const estimate=await f.createEstimate();
  await f.db.exec("alter table public.pa_inquiries add column case_type text default 'PA_EVENT'");
  await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261210191538_paui133_payment_basis.sql'),'utf8'));
  const original=(await f.db.query('select document_id,amount_minor from pa_estimate_revisions where id=$1',[estimate.id])).rows[0];
  const choose='select public.paui133_select_payment_basis($1,$2,$3,$4,$5,$6,$7,$8,$9) result';
  const foreignCase=crypto.randomUUID();
  await f.db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status) values($1,'PA-PAYMENT-FOREIGN','Synthetic other case','other@example.invalid','PA_EVENT','new_inquiry')",[foreignCase]);
  await assert.rejects(f.db.query(choose,[f.actor.id,foreignCase,0,crypto.randomUUID(),'estimate',estimate.id,original.document_id,original.amount_minor,false]),/document_identity_mismatch/u);
  assert.equal((await f.db.query('select count(*)::int n from paui133_payment_basis where inquiry_id in ($1,$2)',[f.inquiryId,foreignCase])).rows[0].n,0);
  assert.equal((await f.db.query('select count(*)::int n from paui133_payment_basis_events where inquiry_id in ($1,$2)',[f.inquiryId,foreignCase])).rows[0].n,0);
  const operation=crypto.randomUUID(),args=[f.actor.id,f.inquiryId,0,operation,'estimate',estimate.id,original.document_id,original.amount_minor,false];
  await assert.rejects(f.db.query(choose,[...args.slice(0,7),original.amount_minor+1,false]),/document_identity_mismatch/u);
  assert.equal((await f.db.query(choose,args)).rows[0].result.status,'unconfirmed');
  assert.equal((await f.db.query(choose,args)).rows[0].result.already_committed,true);
  await assert.rejects(f.db.query(choose,[...args.slice(0,4),'estimate',estimate.id,original.document_id,original.amount_minor,true]),/idempotency_payload_mismatch/u);
  const confirm='select public.paui133_confirm_payment($1,$2,$3,$4,$5,$6,$7) result',confirmOp=crypto.randomUUID();
  const result=(await f.db.query(confirm,[f.actor.id,f.inquiryId,1,confirmOp,'bank_transfer',null,null])).rows[0].result;
  assert.equal(result.status,'confirmed');assert.equal((await f.db.query('select count(*)::int n from pa_payment_records')).rows[0].n,0);
  assert.equal((await f.db.query('select count(*)::int n from pa_contracts')).rows[0].n,0);
  assert.notEqual((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'closed');
  assert.equal((await f.db.query('select payment_date from paui133_payment_basis_events where operation_id=$1',[confirmOp])).rows[0].payment_date,null);
  if(process.env.PAUI133_CLOSE){
   const close='select public.paui133_close_business_case($1,$2,$3,$4,$5,$6) result',op=crypto.randomUUID();
   await assert.rejects(f.db.query("update pa_inquiries set status='closed' where id=$1",[f.inquiryId]),/business_completion_required/u);
   await assert.rejects(f.db.query(close,[f.actor.id,f.inquiryId,2,op,'completed',null]),/case_attention_unresolved/u);
   await f.db.query("insert into pa_case_mail_attention(inquiry_id,attention_state) values($1,'new_customer_reply')",[f.inquiryId]);
   await assert.rejects(f.db.query(close,[f.actor.id,f.inquiryId,2,op,'completed',null]),/case_attention_unresolved/u);
   await f.db.query("update pa_case_mail_attention set attention_state='handled' where inquiry_id=$1",[f.inquiryId]);
   const stateBefore=(await f.db.query('select settlement_state,unresolved_changes from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0];
   await f.db.query("update pa_case_commercial_state set settlement_state='difference_review',unresolved_changes=true where inquiry_id=$1",[f.inquiryId]);
   await assert.rejects(f.db.query(close,[f.actor.id,f.inquiryId,2,crypto.randomUUID(),'completed',null]),/unresolved_change_orders/u);
   assert.notEqual((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'closed');
   if(process.env.PAUI133_MISMATCHED_LEGACY_HOLD){
    await f.db.query('update pa_case_commercial_state set unresolved_changes=false where inquiry_id=$1',[f.inquiryId]);
    assert.equal((await f.db.query('select status from paui133_payment_basis_list where inquiry_id=$1',[f.inquiryId])).rows[0].status,'review');
    await f.db.exec('set role service_role');
    try{assert.equal((await f.db.query('select status from paui133_payment_basis_list where inquiry_id=$1',[f.inquiryId])).rows[0].status,'review');}
    finally{await f.db.exec('reset role');}
    await assert.rejects(f.db.query(close,[f.actor.id,f.inquiryId,2,crypto.randomUUID(),'completed',null]),/unresolved_legacy_settlement/u);
    await f.db.query('select public.paui133_cancel_payment_confirmation($1,$2,$3,$4,$5)',[f.actor.id,f.inquiryId,2,crypto.randomUUID(),'合成の旧精算再確認']);
    const recheck='select public.paui133_confirm_payment($1,$2,$3,$4,$5,$6,$7)';
    await assert.rejects(f.db.query(recheck,[f.actor.id,f.inquiryId,3,crypto.randomUUID(),'cash',null,null]),/payment_confirmation_review_required/u);
    await f.db.query(recheck,[f.actor.id,f.inquiryId,3,crypto.randomUUID(),'cash',null,'旧精算と受領を照合']);
    assert.equal((await f.db.query('select status from paui133_payment_basis_list where inquiry_id=$1',[f.inquiryId])).rows[0].status,'confirmed');
    await f.db.exec('begin');
    const malformed=crypto.randomUUID();
    await f.db.query("insert into paui133_payment_basis_events(id,inquiry_id,operation_id,revision,event_kind,document_id,source_kind,source_id,amount_minor,reason,evidence,created_by) select $1,inquiry_id,$2,999,'confirmed',document_id,source_kind,source_id,amount_minor,'synthetic malformed','{\"legacy_settlement_reviewed\":true}'::jsonb,$3 from paui133_payment_basis where inquiry_id=$4",[malformed,crypto.randomUUID(),f.actor.id,f.inquiryId]);
    await f.db.query('update paui133_payment_basis set confirmation_event_id=$2 where inquiry_id=$1',[f.inquiryId,malformed]);
    assert.equal((await f.db.query('select status from paui133_payment_basis_list where inquiry_id=$1',[f.inquiryId])).rows[0].status,'review');
    await assert.rejects(f.db.query(close,[f.actor.id,f.inquiryId,4,crypto.randomUUID(),'completed',null]),/unresolved_legacy_settlement/u);
    await f.db.exec('rollback');
    await f.db.query('update pa_case_commercial_state set revision=revision+1 where inquiry_id=$1',[f.inquiryId]);
    assert.equal((await f.db.query('select status from paui133_payment_basis_list where inquiry_id=$1',[f.inquiryId])).rows[0].status,'review');
    await assert.rejects(f.db.query(close,[f.actor.id,f.inquiryId,4,crypto.randomUUID(),'completed',null]),/unresolved_legacy_settlement/u);
    await f.db.query('select public.paui133_cancel_payment_confirmation($1,$2,$3,$4,$5)',[f.actor.id,f.inquiryId,4,crypto.randomUUID(),'合成の旧状態変更']);
    await f.db.query(recheck,[f.actor.id,f.inquiryId,5,crypto.randomUUID(),'cash',null,'変更後の旧精算を再照合']);
    assert.equal((await f.db.query(close,[f.actor.id,f.inquiryId,6,crypto.randomUUID(),'completed',null])).rows[0].result.state,'closed');
    assert.equal((await f.db.query('select settlement_state from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0].settlement_state,'difference_review');
    console.log('PAUI-133 explicit legacy hold review permits completion without rewriting legacy state: PASS');return;
   }
   await f.db.query('update pa_case_commercial_state set settlement_state=$2,unresolved_changes=$3 where inquiry_id=$1',[f.inquiryId,stateBefore.settlement_state,stateBefore.unresolved_changes]);
   await assert.rejects(f.db.query(close,[f.actor.id,f.inquiryId,1,op,'completed',null]),/payment_basis_changed/u);
   const closed=(await f.db.query(close,[f.actor.id,f.inquiryId,2,op,'completed',null])).rows[0].result;
   assert.equal(closed.state,'closed');assert.equal((await f.db.query(close,[f.actor.id,f.inquiryId,2,op,'completed',null])).rows[0].result.already_committed,true);
   assert.equal((await f.db.query('select count(*)::int n from pa_payment_records')).rows[0].n,0);
   assert.equal((await f.db.query('select count(*)::int n from pa_contracts')).rows[0].n,0);
   console.log('PAUI-133 business completion: PASS');return;
  }
  if(process.env.PAUI133_INVOICE){
   const sql='select public.paui133_register_invoice($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) result',op=crypto.randomUUID(),invoice=crypto.randomUUID(),doc=crypto.randomUUID();
   const hash=crypto.createHash('sha256').update(f.quote).digest('hex');
   const invoiceArgs=[f.actor.id,f.inquiryId,2,op,invoice,doc,'請求書.pdf',f.quote.toString('base64'),hash,original.amount_minor,true,true];
   const issued=(await f.db.query(sql,invoiceArgs)).rows[0].result;assert.equal(issued.selected.status,'confirmed');
   assert.equal((await f.db.query(sql,invoiceArgs)).rows[0].result.already_committed,true);
   const current=(await f.db.query('select * from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];
   assert.equal(current.document_id,doc);assert.equal(current.source_id,invoice);
   const eventsBefore=(await f.db.query('select * from paui133_payment_basis_events where inquiry_id=$1 order by revision',[f.inquiryId])).rows;
   await assert.rejects(f.db.query(choose,[f.actor.id,foreignCase,0,crypto.randomUUID(),'invoice',invoice,doc,original.amount_minor,false]),/document_identity_mismatch/u);
   assert.equal((await f.db.query('select count(*)::int n from paui133_payment_basis where inquiry_id=$1',[foreignCase])).rows[0].n,0);
   assert.equal((await f.db.query('select count(*)::int n from paui133_payment_basis_events where inquiry_id=$1',[foreignCase])).rows[0].n,0);
   assert.deepEqual((await f.db.query('select * from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0],current);
   assert.deepEqual((await f.db.query('select * from paui133_payment_basis_events where inquiry_id=$1 order by revision',[f.inquiryId])).rows,eventsBefore);
   assert.equal((await f.db.query('select count(*)::int n from pa_payment_records')).rows[0].n,0);
   assert.equal((await f.db.query('select count(*)::int n from pa_contracts')).rows[0].n,0);
   const failed=invoiceArgs.slice();failed[2]=2;failed[3]=crypto.randomUUID();failed[4]=crypto.randomUUID();failed[5]=crypto.randomUUID();
   await assert.rejects(f.db.query(sql,failed),/payment_basis_changed/u);
   assert.equal((await f.db.query('select count(*)::int n from paui133_invoice_revisions')).rows[0].n,1);
   assert.equal((await f.db.query('select count(*)::int n from pa_commercial_documents where id=$1',[failed[5]])).rows[0].n,0);
   console.log('PAUI-133 invoice basis atomicity: PASS');return;
  }
  await assert.rejects(f.db.query(confirm,[f.actor.id,f.inquiryId,1,crypto.randomUUID(),'cash',null,null]),/payment_basis_changed/u);
  async function revise(amount,number){
   const document=crypto.randomUUID(),id=crypto.randomUUID();
   await f.db.query("insert into pa_commercial_documents(id,inquiry_id,document_kind,source_kind,original_filename,mime_type,content,sha256,created_by) select $1,inquiry_id,document_kind,source_kind,$2,mime_type,content,sha256,created_by from pa_commercial_documents where id=$3",[document,`改訂${number}.pdf`,original.document_id]);
   await f.db.query("insert into pa_estimate_revisions(id,inquiry_id,revision_number,document_id,amount_minor,currency,tax_basis,conditions_snapshot,source_kind,issued_by,operation_id) select $1,inquiry_id,$2,$3,$4,currency,tax_basis,conditions_snapshot,source_kind,issued_by,$5 from pa_estimate_revisions where id=$6",[id,number,document,amount,crypto.randomUUID(),estimate.id]);
   await f.db.query('update pa_case_commercial_state set current_estimate_revision_id=$1 where inquiry_id=$2',[id,f.inquiryId]);return {id,document,amount};
  }
  const same=await revise(original.amount_minor,2);
  assert.equal((await f.db.query(choose,[f.actor.id,f.inquiryId,2,crypto.randomUUID(),'estimate',same.id,same.document,same.amount,true])).rows[0].result.status,'confirmed');
  assert.equal((await f.db.query('select confirmation_event_id from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0].confirmation_event_id,
   (await f.db.query('select id from paui133_payment_basis_events where operation_id=$1',[confirmOp])).rows[0].id);
  const changed=await revise(original.amount_minor+10000,3);
  await assert.rejects(f.db.query(choose,[f.actor.id,f.inquiryId,3,crypto.randomUUID(),'estimate',changed.id,changed.document,changed.amount,true]),/confirmation_carry_not_allowed/u);
  assert.equal((await f.db.query(choose,[f.actor.id,f.inquiryId,3,crypto.randomUUID(),'estimate',changed.id,changed.document,changed.amount,false])).rows[0].result.status,'review');
  await assert.rejects(f.db.query(confirm,[f.actor.id,f.inquiryId,4,crypto.randomUUID(),'bank_transfer',null,null]),/payment_confirmation_review_required/u);
  assert.equal((await f.db.query(confirm,[f.actor.id,f.inquiryId,4,crypto.randomUUID(),'bank_transfer',null,'合成の全額受領と過去履歴を確認'])).rows[0].result.status,'confirmed');
  const cancel='select public.paui133_cancel_payment_confirmation($1,$2,$3,$4,$5) result';
  assert.equal((await f.db.query(cancel,[f.actor.id,f.inquiryId,5,crypto.randomUUID(),'合成確認取消'])).rows[0].result.status,'unconfirmed');
  assert.equal((await f.db.query('select count(*)::int n from paui133_payment_basis_events')).rows[0].n,6);
  await assert.rejects(f.db.query("delete from paui133_payment_basis_events where inquiry_id=$1",[f.inquiryId]),/commercial_history_immutable/u);
  const compete=()=>f.db.query(choose,[f.actor.id,f.inquiryId,6,crypto.randomUUID(),'estimate',changed.id,changed.document,changed.amount,false]);
  const outcomes=await Promise.allSettled([compete(),compete()]);
  assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
  assert.match(String(outcomes.find(x=>x.status==='rejected').reason),/payment_basis_changed/u);
  assert.equal((await f.db.query('select count(*)::int n from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0].n,1);
  console.log('PAUI-133 payment basis core: PASS');
 }finally{await f.db.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
