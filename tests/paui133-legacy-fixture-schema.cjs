'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createFixture}=require('./helpers/ara-case-fixture.cjs');
const {caseTransport}=require('./validate-ara-paui095-intake-commercial.cjs');
const {createService}=require('../api/_pa-commercial.cjs');
async function main(){
 const fixture=await createFixture();const {db,actor}=fixture;const transport=caseTransport(fixture);
 try{
  const id='11111111-1111-4111-8111-111111111111';
  await db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status,first_form_data) values($1,'FIXTURE','Fixture','fixture@example.invalid','PA_EVENT','new_inquiry','{}')",[id]);
  const service=createService({fetchImpl:transport.fetchImpl});
  await assert.rejects(service.deskSummaries(),/service_unavailable/u);
  await db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261210191538_paui133_payment_basis.sql'),'utf8'));
  const records=await service.deskSummaries();assert.equal(records.find(x=>x.inquiry_id===id).payment_status,'unset');
  assert.equal((await db.query('select count(*)::int n from pa_payment_records')).rows[0].n,0);
  await db.query('select public.pa_v5_state($1)',[id]);
  await db.query("update pa_case_commercial_state set settlement_state='difference_review',unresolved_changes=false where inquiry_id=$1",[id]);
  const held=await service.deskSummaries();assert.equal(held.find(x=>x.inquiry_id===id).payment_status,'review');
  console.log('PAUI-133 legacy fixture schema and case filter: PASS');
 }finally{await transport.drain();await db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
