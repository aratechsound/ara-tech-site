'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createFixture}=require('./helpers/ara-case-fixture.cjs');
async function main(){
 const f=await createFixture();
 try{
  await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261213100000_paui139_closed_reply_action.sql'),'utf8'));
  const id='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
  for(const [caseId,number] of [[id,'SYNTH-1'],[other,'SYNTH-2']]){
   await f.db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status) values($1,$2,'Synthetic','customer@example.invalid','PA_EVENT','closed')",[caseId,number]);
   await f.db.query("insert into pa_case_progress(inquiry_id,closed_at) values($1,now()-interval '1 hour') on conflict(inquiry_id) do update set closed_at=excluded.closed_at",[caseId]);
  }
  const add=async(message)=>f.db.query("insert into pa_gmail_message_index(gmail_message_id,gmail_thread_id,inquiry_id,direction,message_source,from_address,received_at) values($1,'thread_synthetic',$2,'inbound','gmail_received','customer@example.invalid',now())",[message,id]);
  const record=async(caseId,message)=>f.db.query('select public.paui139_record_closed_reply($1,$2,$3,now(),true) result',[f.actor,caseId,message]);
  const resolve=async(rev)=>f.db.query('select public.paui139_resolve_closed_reply($1,$2,$3) result',[f.actor,id,rev]);
  const action=async()=>(await f.db.query('select pending,revision from paui139_closed_reply_action where inquiry_id=$1',[id])).rows[0];
  await add('msg_one');await record(id,'msg_one');assert.deepEqual(await action(),{pending:true,revision:1});
  await f.db.query("update pa_gmail_message_index set from_address='other@example.invalid' where gmail_message_id='msg_one'");
  await assert.rejects(f.db.query('select public.paui139_authorize_closed_reply($1,$2,$3)',[f.actor,id,'msg_one']),/closed_reply_not_authorized/);
  await f.db.query("update pa_gmail_message_index set from_address='customer@example.invalid' where gmail_message_id='msg_one'");
  await record(id,'msg_one');assert.deepEqual(await action(),{pending:true,revision:1});
  await assert.rejects(record(other,'msg_one'),/closed_reply_message_mismatch/);
  await resolve(1);assert.deepEqual(await action(),{pending:false,revision:2});
  const operation='c'.repeat(64),attempt={actor_id:f.actor,inquiry_id:id,operation_key:operation};
  await assert.rejects(f.db.query('select public.paui139_reserve_closed_reply($1,$2,$3,$4::jsonb)',[f.actor,id,'msg_one',JSON.stringify(attempt)]),/closed_reply_not_authorized/);
  assert.equal((await f.db.query('select count(*)::int n from pa_mail_send_attempts where operation_key=$1',[operation])).rows[0].n,0,'resolving first must not leave a phantom send attempt');
  await record(id,'msg_one');assert.deepEqual(await action(),{pending:false,revision:2});
  await add('msg_two');await record(id,'msg_two');assert.deepEqual(await action(),{pending:true,revision:3});
  await assert.rejects(resolve(2),/closed_reply_changed/);assert.deepEqual(await action(),{pending:true,revision:3});
  await assert.rejects(f.db.query("select public.paui139_record_closed_reply($1,$2,'msg_two',now()-interval '2 hours',true)",[f.actor,id]),/closed_reply_invalid_time/);
  await assert.rejects(f.db.query('select public.paui139_resolve_closed_reply($1,$2,$3)',[other,id,3]),/not_authorized/);
  await f.db.exec('set role authenticated');
  await assert.rejects(f.db.query('select public.paui139_resolve_closed_reply($1,$2,$3)',[f.actor,id,3]),/permission denied/);
  await assert.rejects(f.db.query('select public.paui139_authorize_closed_reply($1,$2,$3)',[f.actor,id,'msg_two']),/permission denied/);
  await assert.rejects(f.db.query('select * from public.paui139_closed_reply_events'),/permission denied/);
  await f.db.exec('reset role');
  await add('boundary');
  await assert.rejects(f.db.query("select public.paui139_record_closed_reply($1,$2,'boundary',(select closed_at-interval '500 milliseconds' from pa_case_progress where inquiry_id=$2),true)",[f.actor,id]),/closed_reply_invalid_time/);
  await f.db.query("select public.paui139_record_closed_reply($1,$2,'boundary',(select closed_at-interval '500 milliseconds' from pa_case_progress where inquiry_id=$2),false)",[f.actor,id]);
  assert.equal((await f.db.query('select unverified from paui139_closed_reply_action where inquiry_id=$1',[id])).rows[0].unverified,true);
  assert.equal((await f.db.query('select status from pa_inquiries where id=$1',[id])).rows[0].status,'closed');
  console.log('PAUI-139 closed follow-up action DB: PASS');
 } finally {await f.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1});
