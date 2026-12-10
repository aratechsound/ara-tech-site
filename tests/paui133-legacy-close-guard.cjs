'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');const {setup}=require('./validate-pam-025-direct-confirmation.cjs');
async function main(){global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};const f=await setup();try{
 await f.db.exec("alter table public.pa_inquiries add column case_type text default 'PA_EVENT'");
 for(const file of ['20261007040000_case_close_002_owner_payment_completion.sql','20261210191538_paui133_payment_basis.sql'])
  await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',file),'utf8'));
 const permissions=(await f.db.query(`select has_table_privilege('anon','public.paui133_payment_basis','SELECT') anon_read,
   has_table_privilege('authenticated','public.paui133_payment_basis_events','SELECT') authenticated_read,
   has_function_privilege('authenticated','public.paui133_close_business_case(uuid,uuid,bigint,uuid,text,text)','EXECUTE') authenticated_close,
   has_function_privilege('service_role','public.paui133_close_business_case(uuid,uuid,bigint,uuid,text,text)','EXECUTE') service_close`)).rows[0];
 assert.deepEqual(permissions,{anon_read:false,authenticated_read:false,authenticated_close:false,service_close:true});
 await f.db.query("update pa_inquiries set status='schedule_confirmed' where id=$1",[f.inquiryId]);
 await f.db.query("update pa_case_progress set current_step=13,invoice_sent=true,invoice_amount=1000 where inquiry_id=$1",[f.inquiryId]);
 const before=(await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status;
 await assert.rejects(f.db.query("select public.update_pa_case_progress($1,'{\"close_reason\":\"payment_received\"}'::jsonb,null)",[f.inquiryId]),/business_completion_required/u);
 assert.equal((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,before);
 assert.equal((await f.db.query('select close_reason from pa_case_progress where inquiry_id=$1',[f.inquiryId])).rows[0].close_reason,null);
 await assert.rejects(f.db.query("select public.confirm_pa_payment_and_close($1,'2020-01-01',1000,'cash',null,false)",[f.inquiryId]),/business_completion_required/u);
 assert.equal((await f.db.query('select count(*)::int n from pa_payment_records where inquiry_id=$1',[f.inquiryId])).rows[0].n,0);
 assert.equal((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,before);
 console.log('PAUI-133 legacy close RPC rollback: PASS');
}finally{await f.db.close();}}main().catch(error=>{console.error(error);process.exitCode=1;});
