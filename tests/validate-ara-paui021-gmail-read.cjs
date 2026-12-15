'use strict';
const assert=require('node:assert/strict');
const {createReadHandler}=require('../api/_pa-workspace-read.cjs');
const {normalizeMessage}=require('../api/_pa-gmail.cjs');
const {canonicalAssetKey}=require('../api/_pa-portal-candidates.cjs');
const {createHash}=require('node:crypto');
const C='11111111-1111-4111-8111-111111111111',OTHER='22222222-2222-4222-8222-222222222222';
const PORTAL='33333333-3333-4333-8333-333333333333',CARD='44444444-4444-4444-8444-444444444444',ASSET='55555555-5555-4555-8555-555555555555';
const bytes=Buffer.from('%PDF-1.4\nfixture\n%%EOF'),token='Bearer '+'fixture-only-'.repeat(4);
const originalBytes=Buffer.from('Subject: fixture\r\n\r\n'+ '文'.repeat(50010));
let mode='',calls=[],providerCalls=0,providerPart;
const attachment={id:'attachment+=',part_id:'1',filename:'見積書 日本語.pdf',mime_type:'application/pdf',size:bytes.length};
function raw(){return {id:'mail1',threadId:mode==='provider-thread'?'foreign':'thread1',labelIds:mode==='not-sent'?[]:['SENT'],internalDate:'1791500000000',payload:{headers:[{name:'From',value:'aratechsound@gmail.com'},{name:'To',value:'fixture@example.invalid'},{name:'Subject',value:'見積履歴'}],parts:[{mimeType:'text/plain',body:{data:Buffer.from(mode==='empty'?'':'新規本文\n> 引用').toString('base64url')}},{mimeType:'application/pdf',filename:'見積書 日本語.pdf',partId:'1',body:{attachmentId:'attachment+=',size:bytes.length}}]}};}
const provider={normalize:normalizeMessage,message:async()=>{providerCalls++;if(mode==='provider-denied')throw Error('gmail_read_403');if(mode==='provider-missing')throw Error('gmail_read_404');return raw();},thread:async()=>{providerCalls++;return {id:'thread1',messages:[raw()]};},attachment:async({partId})=>{providerCalls++;providerPart=partId;return {bytes:mode==='bad-file'?Buffer.from('bad'):bytes,mime:'application/pdf'};}};
provider.original=async()=>{providerCalls++;return {id:'mail1',threadId:mode==='provider-thread'?'foreign':'thread1',
  raw:(mode==='original-large'?Buffer.alloc(4*1024*1024+1):originalBytes).toString('base64url')};};
async function fetchImpl(url,options){calls.push({url,options});const q=new URL(url),table=q.pathname.split('/').at(-1);let data=[];
 if(q.pathname==='/auth/v1/user')data={id:C};
 else if(table==='work_admins')data=mode==='no-admin'?[]:[{user_id:C}];
 else if(table==='pa_inquiries')data=q.searchParams.get('id')==='eq.'+C?[{id:C}]:[];
 else if(table==='paui139_closed_reply_action')data=[{inquiry_id:mode==='followup-foreign'?OTHER:C,pending:true,unverified:false,reply_source_id:'mail1',dispatch_operation:mode==='followup-locked'?'a'.repeat(64):null,revision:mode==='followup-invalid'?'1':1}];
 else if(table==='pa_gmail_thread_links')data=[{inquiry_id:mode==='ambiguous'&&q.searchParams.has('gmail_thread_id')?OTHER:C,gmail_thread_id:'thread1'}];
 else if(table==='pa_gmail_message_index'){
  const row={inquiry_id:mode==='index-conflict'?OTHER:C,gmail_message_id:'mail1',gmail_thread_id:'thread1',snippet:'抜粋のみ',attachment_metadata:mode==='no-attachments'?[]:mode==='duplicate-part'?[attachment,{...attachment,id:'other-token'}]:[attachment]};
  if(mode.startsWith('intake-'))row.direction='outbound';
  if(mode==='old-preview')row.body_text='文'.repeat(50000);
  data=mode==='unindexed'?[]:mode==='duplicate-message'?[row,{...row,inquiry_id:OTHER}]:[row];
  if(mode==='busy-case'&&q.searchParams.has('inquiry_id'))data.push(...Array.from({length:36},(_,i)=>({...row,gmail_message_id:'unrelated'+i})));
 }
 else if(table==='pa_email_deliveries'&&mode.startsWith('intake-')){
  const data=Buffer.from('verified synthetic text');
  if(mode!=='intake-unverified')return new Response(JSON.stringify([{id:ASSET,inquiry_id:C,gmail_message_id:'mail1',gmail_thread_id:'thread1',attachment_manifest:{files:[{filename:'fixture.txt',mime_type:'text/plain',size:data.length,sha256:createHash('sha256').update(data).digest('hex')}]},attachment_matches:['attachment+=']} ]));
  return new Response(JSON.stringify([]));
 }
 else if(table==='pa_portals')data=[{id:PORTAL,case_id:C}];
 else if(table==='pa_portal_document_cards')data=[{id:CARD,portal_id:PORTAL,current_version_id:ASSET}];
 else if(table==='pa_portal_document_versions'||table==='pa_portal_photo_items'){
  const identity={source_provider:'gmail',gmail_part_id:'1',canonical_attachment_key:mode==='bad-key'?'invalid':canonicalAssetKey('mail1','1'),source_byte_size:bytes.length+(mode==='stored-size-mismatch'?1:0),source_content_sha256:mode==='bad-hash'?'0'.repeat(64):createHash('sha256').update(bytes).digest('hex')};
  const source_ref={gmail_message_id:'mail1',gmail_attachment_id:mode==='legacy-current'?attachment.id:'stale-token'};
  data=[{id:ASSET,card_id:CARD,portal_id:PORTAL,source_type:'gmail_attachment',mime_type:'application/pdf',source_ref,...(q.searchParams.get('select').includes('canonical_attachment_key')&&!mode.startsWith('legacy')?identity:{})}];
 }
 return new Response(JSON.stringify(data),{headers:{'content-type':'application/json'}});
}
const handler=createReadHandler({key:'sb_publishable_fixture',fetchImpl,provider});
async function read(path,headers={}){const res={statusCode:200,headers:{},setHeader(k,v){this.headers[k]=v;},end(v){this.body=v;}};await handler({method:'GET',url:'/api/pa-workspace-read?path='+encodeURIComponent(path),headers:{authorization:token,...headers}},res);return res;}
let passed=0;
async function check(name,fn){mode='';const before=providerCalls;await fn(before);passed++;console.log('PASS '+name);}
(async()=>{
 await check('Closed follow-up read requires Owner and binds case',async()=>{
  assert.equal((await read('/data/closed-followups')).statusCode,200);
  assert.equal((await read('/data/case/'+C+'/closed-followup')).statusCode,200);
  mode='followup-locked';const locked=JSON.parse((await read('/data/case/'+C+'/closed-followup')).body).result[0];assert.equal(locked.dispatch_locked,true);assert.equal(locked.dispatch_operation,undefined);
  assert.equal((await read('/data/case/'+OTHER+'/closed-followup')).statusCode,403);
  mode='followup-foreign';assert.equal((await read('/data/case/'+C+'/closed-followup')).statusCode,503);
  mode='followup-invalid';assert.equal((await read('/data/closed-followups')).statusCode,503);
  mode='no-admin';assert.equal((await read('/data/closed-followups')).statusCode,403);
 });
 await check('Owner read-through returns full body, not snippet',async()=>{const r=await read('/data/mail-body/'+C+'/mail1');assert.equal(r.statusCode,200);const b=JSON.parse(r.body).result;assert.equal(b.source,'gmail');assert.equal(b.body_text,'新規本文\n> 引用');});
 await check('Empty Provider body is successful empty, not unavailable',async()=>{mode='empty';const r=await read('/data/mail-body/'+C+'/mail1');assert.equal(JSON.parse(r.body).result.body_state,'empty');});
 await check('Provider refusal and missing original remain distinct',async()=>{mode='provider-denied';assert.equal((await read('/data/mail-body/'+C+'/mail1')).statusCode,403);mode='provider-missing';assert.equal((await read('/data/mail-body/'+C+'/mail1')).statusCode,404);});
 await check('Foreign case has no Provider reads',async before=>{assert.equal((await read('/data/mail-body/'+OTHER+'/mail1')).statusCode,403);assert.equal(providerCalls,before);});
 await check('Revoked Owner has no Provider reads',async before=>{mode='no-admin';assert.equal((await read('/data/mail-body/'+C+'/mail1')).statusCode,403);assert.equal(providerCalls,before);});
 await check('Ambiguous thread denied before Provider',async before=>{mode='ambiguous';assert.equal((await read('/data/mail-body/'+C+'/mail1')).statusCode,403);assert.equal(providerCalls,before);});
 await check('Fresh message/thread mismatch denied',async()=>{mode='provider-thread';assert.equal((await read('/data/mail-body/'+C+'/mail1')).statusCode,403);});
 await check('Legacy body at the old cap is read again from Gmail',async()=>{
  mode='old-preview';const r=await read('/data/mail-body/'+C+'/mail1');
  assert.equal(JSON.parse(r.body).result.source,'gmail');
  assert.equal(JSON.parse(r.body).result.body_state,'ready');
 });
 await check('EML is an exact attachment download and retains the thread binding',async()=>{
  const r=await read('/data/mail-original/'+C+'/mail1');
  assert.equal(r.statusCode,200);assert.deepEqual(r.body,originalBytes);
  assert.equal(r.headers['Content-Type'],'application/octet-stream');
  assert.match(r.headers['Content-Disposition'],/^attachment;/);
  mode='provider-thread';assert.equal((await read('/data/mail-original/'+C+'/mail1')).statusCode,403);
  mode='original-large';assert.equal((await read('/data/mail-original/'+C+'/mail1')).statusCode,413);
 });
 await check('Original EML refuses another case before Gmail',async before=>{
  assert.equal((await read('/data/mail-original/'+OTHER+'/mail1')).statusCode,403);assert.equal(providerCalls,before);
 });
 await check('Opaque attachment ID and Japanese filename retained',async()=>{const r=await read('/data/mail-attachment/'+C+'/mail1/attachment%2B%3D');assert.equal(r.statusCode,200);assert(r.body.equals(bytes));});
 await check('Single body and attachment do not fetch the case mail list',async()=>{
  mode='busy-case';
  for(const [route,select] of [['/data/mail-body/'+C+'/mail1','*'],['/data/mail-attachment/'+C+'/mail1/attachment%2B%3D','gmail_message_id,inquiry_id,gmail_thread_id,direction,attachment_metadata']]){
   const start=calls.length;
   assert.equal((await read(route)).statusCode,200);
   const requests=calls.slice(start).map(c=>new URL(c.url));
   const indexed=requests.filter(q=>q.pathname.endsWith('/pa_gmail_message_index'));
   assert.equal(indexed.length,1);
   assert.equal(indexed[0].searchParams.get('gmail_message_id'),'eq.mail1');
   assert.equal(indexed[0].searchParams.get('select'),select);
   assert.equal(indexed[0].searchParams.get('limit'),'2');
   const threadReads=requests.filter(q=>q.pathname.endsWith('/pa_gmail_thread_links'));
   assert.equal(threadReads.length,1);
   assert.equal(threadReads[0].searchParams.get('gmail_thread_id'),'eq.thread1');
  }
 });
 await check('Duplicate or foreign exact message is denied before Gmail',async before=>{
  const path='/data/mail-body/'+C+'/mail1';
  for(const testMode of ['duplicate-message','index-conflict','unindexed']){
   mode=testMode;assert.equal((await read(path)).statusCode,403);
  }
  assert.equal(providerCalls,before);
 });
 await check('Portal originals use the saved MIME part after attachment ID rotation',async()=>{
  for(const kind of ['version','photo']){
   const r=await read('/data/material/'+C+'/'+kind+'/'+ASSET);
   assert.equal(r.statusCode,200);assert(r.body.equals(bytes));assert.equal(providerPart,'1');
  }
  const index=JSON.parse((await read('/data/materials/'+C)).body).result;
  assert.equal(index.cards[0].versions[0].canonical_attachment_key,undefined);
 });
 await check('Portal binding still refuses ambiguous parts, foreign ownership and wrong saved keys before Gmail',async before=>{
  const path='/data/material/'+C+'/version/'+ASSET;
  for(const [testMode,status] of [['duplicate-part',403],['ambiguous',403],['bad-key',409],['stored-size-mismatch',409],['legacy-stale',403]]){
   mode=testMode;assert.equal((await read(path)).statusCode,status);assert.equal(providerCalls,before);
  }
  assert.equal((await read('/data/material/'+OTHER+'/version/'+ASSET)).statusCode,403);
  assert.equal(providerCalls,before);
 });
 await check('Portal checks saved hash and preserves exact legacy attachment reads',async()=>{
  const path='/data/material/'+C+'/version/'+ASSET;
  mode='bad-hash';assert.equal((await read(path)).statusCode,409);
  mode='legacy-current';assert.equal((await read(path)).statusCode,200);assert.equal(providerPart,undefined);
 });
 await check('Generic attachment is download only and preserves ownership, identity and limits',async()=>{
  const saved={...attachment},loader=provider.attachment,data=Buffer.from('<script>synthetic</script>');
  try{
   attachment.mime_type='text/html';attachment.size=data.length;provider.attachment=async()=>{providerCalls++;return {bytes:data,mime:'text/html'};};
   const oldPath='/data/mail-attachment/'+C+'/mail1/attachment%2B%3D',path='/data/mail-attachment-download/'+C+'/mail1/attachment%2B%3D';
   assert.equal((await read(oldPath)).statusCode,415);const r=await read(path);assert.equal(r.statusCode,200);assert(r.body.equals(data));
   assert.equal(r.headers['Content-Type'],'application/octet-stream');assert.equal(r.headers['Content-Disposition'],'attachment');assert.equal(r.headers['X-Content-Type-Options'],'nosniff');
   for(const m of ['duplicate-message','index-conflict','unindexed','ambiguous','no-admin','no-attachments']){mode=m;const before=providerCalls;assert.equal((await read(path)).statusCode,403,m);assert.equal(providerCalls,before,m+' no provider read');}
   mode='';assert.equal((await read(path.replace(C,OTHER))).statusCode,403);
   attachment.size=data.length+1;assert.equal((await read(path)).statusCode,409);
  }finally{Object.assign(attachment,saved);provider.attachment=loader;}
 });
 await check('No attachments and wrong ID cannot access Provider',async before=>{mode='no-attachments';assert.equal((await read('/data/mail-attachment/'+C+'/mail1/attachment%2B%3D')).statusCode,403);assert.equal(providerCalls,before);});
 await check('PNG JPEG WebP originals pass exact MIME, magic and size',async()=>{
  const saved={...attachment},loader=provider.attachment;
  try{for(const [mime,data] of [['image/png',Buffer.from([137,80,78,71,13,10,26,10])],['image/jpeg',Buffer.from([255,216,255,217])],['image/webp',Buffer.from('RIFF0000WEBP')]]){
   attachment.mime_type=mime;attachment.size=data.length;provider.attachment=async()=>({bytes:data,mime});
   const r=await read('/data/mail-attachment/'+C+'/mail1/attachment%2B%3D');assert.equal(r.statusCode,200);assert(r.body.equals(data));
  }}finally{Object.assign(attachment,saved);provider.attachment=loader;}
 });
 await check('Corrupt PDF refused',async()=>{mode='bad-file';assert.equal((await read('/data/mail-attachment/'+C+'/mail1/attachment%2B%3D')).statusCode,409);});
 await check('Download route also rejects a corrupt PDF',async()=>{mode='bad-file';assert.equal((await read('/data/mail-attachment-download/'+C+'/mail1/attachment%2B%3D')).statusCode,409);});
 await check('Verified intake generic download checks case, delivery, MIME, size and hash',async()=>{
  const saved={...attachment},loader=provider.attachment,data=Buffer.from('verified synthetic text');
  const target='/data/mail-intake-attachment/'+C+'/'+ASSET+'/0';
  try{
   attachment.mime_type='text/plain';attachment.size=data.length;
   provider.attachment=async()=>{providerCalls++;return {bytes:mode==='intake-tamper'?Buffer.alloc(data.length,65):data,mime:'text/plain'};};
   mode='intake-valid';const r=await read(target);assert.equal(r.statusCode,200);assert(r.body.equals(data));assert.equal(r.headers['Content-Type'],'application/octet-stream');assert.equal(r.headers['Content-Disposition'],'attachment');
   assert.equal((await read(target+'/preview')).statusCode,415);
   mode='intake-tamper';assert.equal((await read(target)).statusCode,409);
   mode='intake-unverified';const before=providerCalls;assert.equal((await read(target)).statusCode,403);assert.equal(providerCalls,before);
   mode='intake-valid';assert.equal((await read(target.replace(C,OTHER))).statusCode,403);
  }finally{Object.assign(attachment,saved);provider.attachment=loader;}
 });
 await check('Unindexed Gmail SENT estimates included as history only',async()=>{mode='unindexed';const r=await read('/data/sent-estimates/'+C);assert.equal(r.statusCode,200);const s=JSON.parse(r.body).result;assert.equal(s.messages.length,1);assert.equal(s.messages[0].registration,'unverified');assert.equal(s.messages[0].validity,'unknown');assert.equal(s.messages[0].attachment_metadata[0].filename,'見積書 日本語.pdf');});
 await check('Non-SENT mail excluded',async()=>{mode='not-sent';assert.equal(JSON.parse((await read('/data/sent-estimates/'+C)).body).result.messages.length,0);});
 await check('Index conflict stays explicitly unknown',async()=>{mode='index-conflict';const s=JSON.parse((await read('/data/sent-estimates/'+C)).body).result;assert.equal(s.messages.length,0);assert.equal(s.unknown[0].code,'mail_index_conflict');});
 await check('Unindexed history PDF uses exact bound stable MIME part',async()=>{mode='unindexed';const r=await read('/data/sent-estimate-attachment/'+C+'/mail1/1');assert.equal(r.statusCode,200);assert(r.body.equals(bytes));});
 await check('Ambiguous history has zero Provider access',async before=>{mode='ambiguous';const s=JSON.parse((await read('/data/sent-estimates/'+C)).body).result;assert.equal(s.messages.length,0);assert.equal(s.unknown[0].code,'ambiguous_thread_binding');assert.equal(providerCalls,before);});
 await check('All DB requests retain Owner JWT, public key and GET; no DML/RPC',async()=>{assert(calls.every(c=>c.options.method==='GET'&&c.options.headers.authorization===token&&c.options.headers.apikey==='sb_publishable_fixture'&&!c.url.includes('/rpc/')));});
 await check('Canonical OAuth and Gmail GET only; no service DB path',async()=>{
  const {createProvider}=require('../api/_pa-workspace-gmail.cjs');
  const names=['GMAIL_CLIENT_ID','GMAIL_CLIENT_SECRET','GMAIL_REFRESH_TOKEN','GMAIL_SENDER_ADDRESS','GMAIL_REPLY_TO'];
  const saved=Object.fromEntries(names.map(k=>[k,process.env[k]]));
  for(const k of names)process.env[k]=k.endsWith('ADDRESS')||k.endsWith('TO')?'fixture@example.invalid':'fixture-only';
  const requests=[];
  try{
   const p=createProvider(async(url,options)=>{
    requests.push({url,method:options.method||'GET'});
    const data=url==='https://oauth2.googleapis.com/token'?{access_token:'fixture-only'}:url.endsWith('/profile')?{emailAddress:'aratechsound@gmail.com'}:url.includes('/attachments/')?{data:bytes.toString('base64url')}:raw();
    return new Response(JSON.stringify(data));
   });
   const message=await p.message('mail1'),file=await p.attachment({messageId:'mail1',metadata:attachment,raw:message});assert(file.bytes.equals(bytes));
   message.payload.parts.push({mimeType:'application/pdf',filename:attachment.filename,partId:'2',body:{attachmentId:'fresh-token',size:bytes.length}});
   const exact=await p.attachment({messageId:'mail1',metadata:attachment,partId:'2',raw:message});
   assert(exact.bytes.equals(bytes));assert(requests.at(-1).url.endsWith('/attachments/fresh-token'));
   const requestCount=requests.length;
   await assert.rejects(()=>p.attachment({messageId:'mail1',metadata:attachment,partId:'9',raw:message}),/attachment_mail_mismatch/);
   assert.equal(requests.length,requestCount);
   assert(requests.every(r=>r.url==='https://oauth2.googleapis.com/token'?r.method==='POST':r.url.startsWith('https://gmail.googleapis.com/gmail/v1/users/me/')&&r.method==='GET'));
   assert(requests.some(r=>r.url.includes('/profile')));
   await assert.rejects(()=>p.attachment({messageId:'mail1',metadata:{...attachment,size:999},raw:message}),/asset_identity_mismatch/);
   const wrong=createProvider(async url=>new Response(JSON.stringify(url.includes('oauth2')?{access_token:'fixture-only'}:{emailAddress:'wrong@example.invalid'})));
   await assert.rejects(()=>wrong.message('mail1'),/gmail_mailbox_mismatch/);
  }finally{for(const k of names)if(saved[k]===undefined)delete process.env[k];else process.env[k]=saved[k];}
 });
 console.log('PASS '+passed+'/'+passed+' LOCAL_FIXTURE_ONLY');
})().catch(e=>{console.error(e);process.exitCode=1;});
