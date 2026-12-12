'use strict';
const assert=require('node:assert/strict');
const {setup}=require('./validate-pam-025-direct-confirmation.cjs');
const {createService}=require('../api/_pa-commercial.cjs');
async function main(){
 global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};
 const f=await setup();
 try{
  for(const id of [f.inquiryId,f.otherId])await f.db.query(`insert into pa_payment_records(inquiry_id,payment_date,amount,payment_method,confirmation_memo,confirmed_by,confirmed_by_label)
   select $1,'2026-12-01',1000,'cash','synthetic history',$2,'fixture owner' from generate_series(1,205)`,[id,f.actor.id]);
  const snapshot=await f.service.snapshot(f.inquiryId);
  assert.equal(snapshot.payments.length,205);
  assert(snapshot.payments.every(item=>item.inquiry_id===f.inquiryId));
  assert.equal(new Set(snapshot.payments.map(item=>item.id)).size,205);
  let observedSecondPage=false;const pending=new Set();
  const failingFetch=async(url,options)=>{
   const parsed=new URL(url);
   if(parsed.pathname.endsWith('/pa_payment_records')&&parsed.searchParams.has('id')){
    observedSecondPage=true;return new Response('{}',{status:503,headers:{'content-type':'application/json'}});
   }
   const task=f.fetchImpl(url,options);pending.add(task);
   try{return await task;}finally{pending.delete(task);}
  };
  const service=createService({fetchImpl:failingFetch});
  await assert.rejects(service.snapshot(f.inquiryId));
  while(pending.size)await Promise.allSettled([...pending]);
  assert.equal(observedSecondPage,true);
  assert.equal(f.state.sendCount,0);
  console.log('PAUI-132 case payment history pagination and failure: PASS');
 }finally{await f.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
