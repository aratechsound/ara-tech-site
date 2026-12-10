'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const mail = require('../api/_pa-mail.cjs');
const gmail = require('../api/_pa-gmail.cjs');

async function main() {
  process.env.SUPABASE_URL='https://fixture.invalid';
  process.env.SUPABASE_SERVICE_ROLE_KEY='fixture-service';
  const inquiryId=crypto.randomUUID(), actorId=crypto.randomUUID(), jobId=crypto.randomUUID();
  const messageId='synthetic_msg',threadId='synthetic_thread',recipient='recipient@example.invalid';
  const body='自由な本文',subject='Subject',data=Buffer.from('reference bytes');
  const attachments=[{filename:'資料.txt',mime_type:'text/plain',data:data.toString('base64url')}];
  const rfc=`<pa-once-${crypto.createHash('sha256').update(`paui132:${jobId}`).digest('hex')}@ara-tech.cc>`;
  const raw={id:messageId,threadId,labelIds:['SENT'],internalDate:'1788254400000',payload:{mimeType:'multipart/mixed',
    headers:[{name:'From',value:'aratechsound@gmail.com'},{name:'To',value:recipient},{name:'Subject',value:subject},{name:'Message-ID',value:rfc}],
    parts:[{mimeType:'text/plain',body:{data:Buffer.from(mail.normalizeCustomerBody(body)).toString('base64url')}},
      {mimeType:'text/plain',filename:'safe.txt',partId:'1',body:{data:data.toString('base64url'),size:data.length}}]}};
  const state={links:[],messages:[],calls:[]};
  const response = value => new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});
  const fetchImpl=async(url,options={})=>{
    const u=new URL(url),method=options.method||'GET'; state.calls.push({host:u.host,path:u.pathname,method});
    if(u.host==='oauth2.googleapis.com')return response({access_token:'fixture',expires_in:3600});
    if(u.host==='gmail.googleapis.com'&&u.pathname.endsWith('/profile'))return response({emailAddress:'aratechsound@gmail.com'});
    if(u.host==='gmail.googleapis.com'&&u.pathname.endsWith('/messages/'+messageId))return response(raw);
    assert.equal(u.origin,'https://fixture.invalid');
    if(u.pathname.endsWith('/pa_inquiries'))return response([{id:inquiryId,status:'active',case_type:'PA_EVENT',email:null}]);
    if(u.pathname.endsWith('/pa_gmail_thread_links')){
      if(method==='POST'){const row=JSON.parse(options.body);state.links=[row];return response([row]);}
      return response(state.links);
    }
    if(u.pathname.endsWith('/pa_gmail_message_index')){
      if(method==='POST'){const row=JSON.parse(options.body);state.messages=[row];return response([row]);}
      return response(state.messages);
    }
    throw Error('unexpected fixture request: '+u.pathname);
  };
  Object.assign(process.env,{GMAIL_CLIENT_ID:'fixture',GMAIL_CLIENT_SECRET:'fixture',GMAIL_REFRESH_TOKEN:'fixture',
    GMAIL_SENDER_ADDRESS:'aratechsound@gmail.com',GMAIL_REPLY_TO:'aratechsound@gmail.com'});
  const args={inquiryId,actorId,recipient,subject,body,attachments,jobId,messageId,threadId};
  const result=await gmail.projectNewCommercialDelivery(args,fetchImpl);
  assert.equal(result.readback_pending,false);
  assert.equal(state.links[0].inquiry_id,inquiryId);
  assert.equal(state.messages[0].gmail_message_id,messageId);
  assert.equal(state.messages[0].attachment_metadata[0].original_filename,'資料.txt');
  assert.equal((await gmail.projectNewCommercialDelivery(args,fetchImpl)).readback_pending,false);
  assert.equal(state.messages.length,1);
  assert(!state.calls.some(call=>call.path.endsWith('/messages/send')));
  const quote=Buffer.from('%PDF-isolated-quote'),other=Buffer.from('other reference');
  const multi=[{filename:'見積原本.pdf',mime_type:'application/pdf',data:quote.toString('base64url')},
    {filename:'資料.txt',mime_type:'text/plain',data:data.toString('base64url')},{filename:'資料.txt',mime_type:'text/plain',data:other.toString('base64url')}];
  raw.payload.parts=[raw.payload.parts[0],...multi.map((part,index)=>({mimeType:part.mime_type,filename:'provider-name-'+index,partId:String(index+1),body:{data:part.data,size:Buffer.from(part.data,'base64url').length}}))];
  assert.equal((await gmail.projectNewCommercialDelivery({...args,attachments:multi},fetchImpl)).readback_pending,false);
  assert.deepEqual(state.messages[0].attachment_metadata.map(item=>item.original_filename),['見積原本.pdf','資料.txt','資料.txt']);
  raw.payload.parts[2].body.data=Buffer.from('tampered').toString('base64url');
  await assert.rejects(gmail.projectNewCommercialDelivery({...args,attachments:multi},fetchImpl),/mail_index_pending/u);
  raw.payload.parts=[raw.payload.parts[0],{mimeType:'text/plain',filename:'safe.txt',partId:'1',body:{data:data.toString('base64url'),size:data.length}}];
  raw.payload.parts[1].body.data=Buffer.from('changed').toString('base64url');
  await assert.rejects(gmail.projectNewCommercialDelivery(args,fetchImpl),/mail_index_pending/u);
  assert.equal(state.messages.length,1);
  console.log('PAUI-132 history projection: PASS');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
