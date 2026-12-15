'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {setup}=require('./validate-pam-025-direct-confirmation.cjs');
async function main(){
 global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};const f=await setup();
 try{
  const names=['20261204040858_paui114_preserve_active_confirmation.sql',
   '20261210191538_paui133_payment_basis.sql','20261210195309_paui133_invoice_mail.sql','20261210230214_paui134_invoice_payment_dates.sql',
   '20261211090000_paui132_confirmation_attachments.sql','20261211091000_paui132_issue_confirmation.sql',
   '20261211092000_paui132_claim_confirmation.sql','20261211100000_paui132_signed_changes.sql',
   '20261211114000_paui132_estimate_composer_outbox.sql'];
  assert.deepEqual(names,[...names].sort());
  for(const name of names)await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',name),'utf8'));
  const objects=(await f.db.query("select to_regclass('public.paui133_payment_basis') basis,to_regclass('public.paui132_confirmation_attachments') attachments,to_regclass('public.paui133_legacy_payment_cases') legacy,to_regclass('public.paui134_invoice_date_events') dates,to_regclass('public.paui132_billing_adjustments') excluded" )).rows[0];
  assert.ok(objects.basis);assert.ok(objects.attachments);assert.ok(objects.legacy);assert.ok(objects.dates);assert.equal(objects.excluded,null);
  const perms=(await f.db.query("select has_table_privilege('anon','public.paui133_legacy_payment_cases','select') anon,has_table_privilege('service_role','public.paui133_legacy_payment_cases','select') svc")).rows[0];
  assert.equal(perms.anon,false);assert.equal(perms.svc,true);
  for(const role of ['anon','authenticated','service_role']){
   const result=(await f.db.query("select has_function_privilege($1,'public.pa_contract_issue(uuid,uuid,uuid,text,jsonb,text)','EXECUTE') allowed",[role])).rows[0];
   assert.equal(result.allowed,false,`legacy formal issue must not be executable by ${role}`);
  }
  console.log('PAUI-133 candidate migration set isolated apply: PASS');
 }finally{await f.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
