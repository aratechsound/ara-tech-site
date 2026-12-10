'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const {setup}=require('./validate-pam-025-direct-confirmation.cjs');
const migration=name=>fs.readFileSync(path.join(__dirname,'../supabase/migrations',name),'utf8');
async function main(){
 global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};
 const f=await setup();
 try{
  await f.db.exec("alter table public.pa_inquiries add column case_type text default 'PA_EVENT'");
  await f.db.exec(migration('20261210191538_paui133_payment_basis.sql'));
  await f.db.exec(migration('20261210230214_paui134_invoice_payment_dates.sql'));
  const invoice=crypto.randomUUID(),document=crypto.randomUUID(),operation=crypto.randomUUID();
  const hash=crypto.createHash('sha256').update(f.quote).digest('hex');
  await f.db.query('select public.paui133_register_invoice($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
   [f.actor.id,f.inquiryId,0,crypto.randomUUID(),invoice,document,'invoice.pdf',f.quote.toString('base64'),hash,110000,false,false]);
  const sql='select public.paui134_change_invoice_dates($1,$2,$3,$4,$5,$6,$7,$8,$9) result';
  const args=[f.actor.id,f.inquiryId,invoice,0,operation,'2026-12-20','2026-12-15','合意確認','合成の顧客連絡'];
  assert.equal((await f.db.query(sql,args)).rows[0].result.revision,1);
  assert.equal((await f.db.query(sql,args)).rows[0].result.already_committed,true);
  await assert.rejects(f.db.query(sql,[...args.slice(0,6),'2026-12-16',...args.slice(7)]),/idempotency_payload_mismatch/u);
  await assert.rejects(f.db.query(sql,[f.actor.id,f.inquiryId,invoice,0,crypto.randomUUID(),null,null,'理由','根拠']),/billing_revision_changed/u);
  await assert.rejects(f.db.query(sql,[f.actor.id,f.otherId,invoice,1,crypto.randomUUID(),null,null,'理由','根拠']),/invalid_billing/u);
  await assert.rejects(f.db.query(sql,[f.actor.id,f.inquiryId,invoice,1,crypto.randomUUID(),null,null,'','根拠']),/invalid_billing/u);
  await assert.rejects(f.db.query(sql,['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',f.inquiryId,invoice,1,crypto.randomUUID(),null,null,'理由','根拠']),/admin|authoriz|permission/iu);
  assert.equal((await f.db.query(sql,[f.actor.id,f.inquiryId,invoice,1,crypto.randomUUID(),null,'2026-12-18','未確定へ訂正','合成の再確認'])).rows[0].result.revision,2);
  const rows=(await f.db.query('select revision,due_date::text,customer_planned_payment_on::text from paui134_invoice_date_events order by revision')).rows;
  assert.deepEqual(rows.map(x=>[Number(x.revision),x.due_date,x.customer_planned_payment_on]),[[1,'2026-12-20','2026-12-15'],[2,null,'2026-12-18']]);
  const race=()=>f.db.query(sql,[f.actor.id,f.inquiryId,invoice,2,crypto.randomUUID(),'2026-12-25',null,'理由','根拠']);
  const outcomes=await Promise.allSettled([race(),race()]);
  assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
  assert.match(outcomes.find(x=>x.status==='rejected').reason.message,/billing_revision_changed/u);
  await assert.rejects(f.db.query('delete from paui134_invoice_date_events where invoice_id=$1',[invoice]),/commercial_history_immutable/u);
  assert.equal((await f.db.query('select count(*)::int n from paui133_payment_basis')).rows[0].n,0);
  assert.equal((await f.db.query('select count(*)::int n from pa_payment_records')).rows[0].n,0);
  assert.equal((await f.db.query("select has_table_privilege('anon','public.paui134_invoice_date_events','select') allowed")).rows[0].allowed,false);
  assert.equal((await f.db.query("select has_function_privilege('authenticated','public.paui134_change_invoice_dates(uuid,uuid,uuid,bigint,uuid,date,date,text,text)','execute') allowed")).rows[0].allowed,false);
  console.log('PAUI-134 invoice dates isolated DB: PASS');
 }finally{await f.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
