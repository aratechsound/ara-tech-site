'use strict';
const assert=require('node:assert/strict');
const {createReadHandler}=require('../api/_pa-workspace-read.cjs');
const A='11111111-1111-4111-8111-111111111111', B='22222222-2222-4222-8222-222222222222', USER='33333333-3333-4333-8333-333333333333';
const response=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
async function main(){
 let failB=false,wrongBinding=false;
 const fetchImpl=async(url,options)=>{
  assert.equal(options.method,'GET');const u=new URL(url),name=u.pathname.split('/').at(-1),id=u.searchParams.get('inquiry_id')?.slice(3)||u.searchParams.get('id')?.slice(3);
  if(u.pathname==='/auth/v1/user')return response({id:USER});
  if(name==='work_admins')return response([{user_id:USER}]);
  if(name==='pa_inquiries')return response(id?[{id}]:[{id:A,event_name:'案件A',inquiry_number:'A'},{id:B,event_name:'案件B',inquiry_number:'B'}]);
  if(failB&&id===B&&name==='pa_gmail_message_index')return response({},503);
  if(name==='pa_gmail_thread_links')return response([{inquiry_id:id,gmail_thread_id:'thread_'+id.slice(0,1)}]);
  if(name==='pa_gmail_message_index')return response([{inquiry_id:wrongBinding&&id===B?A:id,gmail_thread_id:'thread_'+id.slice(0,1),gmail_message_id:'message_'+id.slice(0,1),direction:'inbound',subject:'件名',attachment_metadata:[{id:'attachment_1',filename:'資料.pdf'}]}]);
  if(name==='pa_portals')return response([]);
  if(name==='pa_commercial_documents')return response([{id:'44444444-4444-4444-8444-444444444444',inquiry_id:id,original_filename:'見積.pdf'}]);
  if(['pa_estimate_revisions','pa_contract_offers','pa_billings'].includes(name))return response([]);
  throw Error('unexpected '+name);
 };
 const handler=createReadHandler({fetchImpl,key:'sb_publishable_fixture'});
 async function read(route){
  let payload;const res={setHeader(){},end(data){payload=JSON.parse(data);}};
  await handler({method:'GET',headers:{authorization:'Bearer '+ 'x'.repeat(30),host:'ara-tech.cc'},url:'/api/pa-workspace-read?path='+encodeURIComponent(route)},res);
  assert.equal(res.statusCode,200,JSON.stringify(payload));return payload.result;
 }
 let result=await read('/data/global-mail');assert.equal(result.complete,true);assert.equal(result.entries.length,2);assert.equal(result.case_count,2);
 wrongBinding=true;result=await read('/data/global-mail');assert.equal(result.complete,false);assert.equal(result.entries.length,1);assert.equal(result.failures[0].case_id,B);
 wrongBinding=false;failB=true;result=await read('/data/global-materials');assert.equal(result.complete,false);assert(result.entries.some(x=>x.case_id===A&&x.kind==='mail_attachment'));assert(result.entries.some(x=>x.case_id===B&&x.kind==='commercial_document'));assert(result.failures.some(x=>x.case_id===B&&x.source==='mail_attachments'));
 console.log('PAUI-132 global read: PASS');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
