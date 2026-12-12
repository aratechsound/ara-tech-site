'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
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
  const doc=crypto.randomUUID(),event=crypto.randomUUID(),source=crypto.randomUUID(),bytes=Buffer.from('synthetic local document');
  await db.query("insert into pa_commercial_documents(id,inquiry_id,document_kind,source_kind,original_filename,mime_type,content,sha256,created_by) values($1,$2,'estimate','private_upload','synthetic.pdf','application/pdf',$3,$4,$5)",[doc,id,bytes,crypto.createHash('sha256').update(bytes).digest('hex'),actor]);
  await db.query("insert into paui133_payment_basis_events(id,inquiry_id,operation_id,revision,event_kind,document_id,source_kind,source_id,amount_minor,reason,evidence,created_by) values($1,$2,$3,1,'confirmed',$4,'estimate',$5,1000,'synthetic review',$6::jsonb,$7)",[event,id,crypto.randomUUID(),doc,source,JSON.stringify({legacy_settlement_reviewed:true,legacy_state_revision:0}),actor]);
  await db.query("insert into paui133_payment_basis(inquiry_id,revision,document_id,source_kind,source_id,amount_minor,status,confirmation_event_id,updated_by) values($1,1,$2,'estimate',$3,1000,'confirmed',$4,$5)",[id,doc,source,event,actor]);
  const reviewed=await service.deskSummaries();assert.equal(reviewed.find(x=>x.inquiry_id===id).payment_status,'confirmed');
  await db.query('update pa_case_commercial_state set revision=revision+1 where inquiry_id=$1',[id]);
  const stale=await service.deskSummaries();assert.equal(stale.find(x=>x.inquiry_id===id).payment_status,'review');
  console.log('PAUI-133 legacy fixture schema and case filter: PASS');
 }finally{await transport.drain();await db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
