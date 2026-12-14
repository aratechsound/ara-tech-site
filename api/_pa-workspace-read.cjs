'use strict';
// PAUI-015: same-origin Owner JWT read adapter, derived from accepted R2 binding guards.
// All upstream requests are GET. No privileged credential, rate bucket, sync or business RPC.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { canonicalAssetKey } = require('./_pa-portal-candidates.cjs');
const { MAIL_BODY_PREVIEW_LIMIT } = require('./_pa-gmail.cjs');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SUPABASE = 'https://kogbnremsouajxxsgxro.supabase.co';

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_ORIGINAL_MAIL_BYTES = 4 * 1024 * 1024;
const MIME = new Set(['application/pdf','image/png','image/jpeg','image/webp']);
const BASIC = Object.freeze({
  tokens: ['pa_schedule_tokens','id,issued_at,expires_at,revoked_at,answered_at','issued_at.desc'],
  responses: ['pa_schedule_responses','*',null],
  audit: ['pa_inquiry_audit','occurred_at,action,details','occurred_at.desc'],
  deliveries: ['pa_email_deliveries','id,inquiry_id,message_type,recipient,subject,body,status,requested_at,sent_at,failed_at,gmail_message_id,gmail_thread_id,error_summary,is_retry,attempt_number,retry_of,attachment_manifest,attachment_readback_state,attachment_matches','requested_at.desc,id.asc'],
  payments: ['pa_payment_records','*','confirmed_at.desc'],
  links: ['pa_gmail_thread_links','*',null],
  attention: ['pa_case_mail_attention','*',null],
  'closed-followup': ['paui139_closed_reply_action','inquiry_id,pending,unverified,reply_source_id,dispatch_operation,revision',null]
});
class ReadError extends Error {
  constructor(code,status=503){super(code);this.code=code;this.status=status;}
}
function assertId(value){if(!UUID.test(value||''))throw new ReadError('invalid_identity',400);return value;}
function validateClosedFollowups(rows,caseId){
  if(!Array.isArray(rows)||caseId&&rows.length>1||new Set(rows.map(row=>row.inquiry_id)).size!==rows.length||rows.some(row=>
    !UUID.test(row.inquiry_id||'')||caseId&&row.inquiry_id!==caseId||typeof row.pending!=='boolean'||typeof row.unverified!=='boolean'||(row.reply_source_id!==null&&!/^[A-Za-z0-9_-]{1,200}$/.test(row.reply_source_id||''))||(row.dispatch_operation!==null&&!/^[a-f0-9]{64}$/.test(row.dispatch_operation||''))||!Number.isSafeInteger(row.revision)||row.revision<0))throw new ReadError('invalid_read_response',503);
  return rows.map(({inquiry_id,pending,unverified,reply_source_id,dispatch_operation,revision})=>({inquiry_id,pending,unverified,reply_source_id,dispatch_locked:Boolean(dispatch_operation),revision}));
}
function contentType(mime){return String(mime||'').split(';')[0].trim().toLowerCase();}
function mailBodyProjection(message,{stored=false}={}){
  const body_text=message.body_text||'',body_html=message.body_html||'';
  const body_text_truncated=message.body_text_truncated??(stored&&body_text.length>=MAIL_BODY_PREVIEW_LIMIT-1);
  const body_html_truncated=message.body_html_truncated??(stored&&body_html.length>=MAIL_BODY_PREVIEW_LIMIT-1);
  return {body_text,body_html,body_text_truncated,body_html_truncated,
    body_state:body_text_truncated||body_html_truncated?'partial':body_text||body_html?'ready':'empty'};
}
function validMagic(bytes,mime){
  if(mime==='application/pdf')return bytes.subarray(0,5).toString()==='%PDF-';
  if(mime==='image/png')return bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(mime==='image/jpeg')return bytes[0]===255&&bytes[1]===216&&bytes.at(-2)===255&&bytes.at(-1)===217;
  if(mime==='image/webp')return bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';
  return false;
}
async function boundedBytes(response){
  if(Number(response.headers.get('content-length'))>MAX_BYTES)throw new ReadError('file_too_large',413);
  const reader=response.body.getReader(),parts=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>MAX_BYTES)throw new ReadError('file_too_large',413);parts.push(Buffer.from(value));}}
  finally{await reader.cancel().catch(()=>{});}
  return Buffer.concat(parts);
}
function parsePublicConfig(config){
  // Vercel compiles the included ESM asset to CommonJS and may normalize quote
  // style. The pinned target and public-key requirement remain identical.
  const literal=name=>config.match(new RegExp('\\b'+name+'\\s*=\\s*(["\\\'])([^"\\\']+)\\1'))?.[2];
  if(literal('SUPABASE_URL')!==SUPABASE)throw Error('target_identity_refused');
  const key=literal('SUPABASE_ANON_KEY');
  if(!key?.startsWith('sb_publishable_'))throw Error('public_key_required');
  return key;
}
function publicKey(){
  return parsePublicConfig(fs.readFileSync(path.join(__dirname,'../js/supabase-config.js'),'utf8'));
}
function createReadHandler({fetchImpl=fetch,key=publicKey(),readMailAttachment,provider=require("./_pa-workspace-gmail.cjs"),routineCaseNumbers=process.env.PA_DESK_ROUTINE_CASE_NUMBERS}={}){
  const routineCases=new Set((routineCaseNumbers||'').split(',').map(number=>number.trim()).filter(Boolean));
  if(!key.startsWith('sb_publishable_'))throw Error('public_key_required');
  async function request(url,{token}={}){
    const q=new URL(url);
    if(q.origin!==SUPABASE || !['/auth/v1/user','/rest/v1/','/storage/v1/object/'].some(p=>q.pathname.startsWith(p)) || q.pathname.includes('/rpc/'))throw new ReadError('destination_refused',403);
    const response=await fetchImpl(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(20000),headers:{apikey:key,authorization:token,accept:'application/json'}});
    if(!response.ok)throw new ReadError(response.status===403?'acl_denied':response.status===401?'login_required':response.status===404?'not_found':'read_unavailable',[401,403,404].includes(response.status)?response.status:503);
    return response;
  }
  async function admin(token){
    if(!/^Bearer [A-Za-z0-9_.-]{20,8000}$/.test(token||''))throw new ReadError('login_required',401);
    const user=await(await request(SUPABASE+'/auth/v1/user',{token})).json();assertId(user.id);
    let admins;
    try{admins=await rows('work_admins',{user_id:'eq.'+user.id,select:'user_id',limit:2},token);}catch(error){if(error.status===403)throw new ReadError('admin_required',403);throw error;}
    if(admins.length!==1||admins[0].user_id!==user.id)throw new ReadError('admin_required',403);
  }
  async function rows(table,params,token,direct=false){
    const url=new URL(SUPABASE+'/rest/v1/'+table);
    for(const [k,v]of Object.entries(params))if(v!==null&&v!==undefined)url.searchParams.set(k,v);
    const result=await(await request(url.href,{token})).json();
    if(!Array.isArray(result))throw new ReadError('invalid_read_response',503);
    return result;
  }
  async function allRows(table,params,token){
    const result=[];
    for(let offset=0;offset<100000;offset+=500){const batch=await rows(table,{...params,limit:500,offset},token);result.push(...batch);if(batch.length<500)return result;}
    throw new ReadError('incomplete_result',503);
  }
  async function readableCase(id,token){
    const list=await rows('pa_inquiries',{id:'eq.'+assertId(id),select:'id',deleted_at:'is.null',limit:2},token);
    if(list.length!==1||list[0].id!==id)throw new ReadError('case_not_readable',403);
  }
  async function materials(id,token,{includeAssetIdentity=false}={}){
    await readableCase(id,token);
    const portal=await rows('pa_portals',{case_id:'eq.'+id,select:'id,case_id',limit:2},token,true);
    if(portal.length>1||portal.some(p=>p.case_id!==id))throw new ReadError('case_binding_mismatch',403);
    if(!portal.length)return {cards:[],photos:[],portal_exists:false};
    const portalId=assertId(portal[0].id);
    const cards=await allDirect('pa_portal_document_cards',{portal_id:'eq.'+portalId,archived_at:'is.null',select:'id,portal_id,category,title,owner_kind,sort_order,current_version_id,created_at',order:'sort_order.asc,id.asc'},token);
    if(cards.some(c=>c.portal_id!==portalId||!UUID.test(c.id)))throw new ReadError('case_binding_mismatch',403);
    const identity=includeAssetIdentity?',source_provider,gmail_part_id,canonical_attachment_key,source_content_sha256,source_byte_size':'';
    const versions=cards.length?await allDirect('pa_portal_document_versions',{card_id:`in.(${cards.map(c=>c.id).join(',')})`,archived_at:'is.null',select:'id,card_id,source_type,source_ref,display_filename,mime_type,version_label,contributor_kind,source_created_at,created_at'+identity,order:'created_at.desc,id.asc'},token):[];
    const photos=await allDirect('pa_portal_photo_items',{portal_id:'eq.'+portalId,archived_at:'is.null',select:'id,portal_id,source_type,source_ref,display_filename,mime_type,caption,contributor_kind,owner_kind,source_created_at,sort_order,created_at'+identity,order:'sort_order.asc,id.asc'},token);
    if(versions.some(v=>!cards.some(c=>c.id===v.card_id))||photos.some(p=>p.portal_id!==portalId))throw new ReadError('case_binding_mismatch',403);
    return {portal_exists:true,cards:cards.map(c=>({...c,versions:versions.filter(v=>v.card_id===c.id)})),photos};
  }
  async function allDirect(table,params,token){
    const result=[];
    for(let offset=0;offset<10000;offset+=500){const batch=await rows(table,{...params,limit:500,offset},token,true);result.push(...batch);if(batch.length<500)return result;}
    throw new ReadError('incomplete_result',503);
  }
  async function asset(id,kind,assetId,token){
    const model=await materials(id,token,{includeAssetIdentity:true});assertId(assetId);
    const item=kind==='version'?model.cards.flatMap(c=>c.versions).find(v=>v.id===assetId):kind==='photo'?model.photos.find(v=>v.id===assetId):null;
    if(!item)throw new ReadError('asset_case_mismatch',403);
    // Gmail attachment retrieval requires the existing canonical Provider module and
    // credential/session path; never get a refresh token or use an alternate path here.
    if(['gmail_attachment','pa_attachment'].includes(item.source_type)){
      const ref=item.source_ref||{};
      const original=await mailAttachment(id,ref.gmail_message_id,ref.gmail_attachment_id,token,item);
      if(original.mime!==contentType(item.mime_type))throw new ReadError('asset_identity_mismatch',409);
      return original;
    }
    if(item.source_type!=='portal_upload')throw new ReadError('canonical_attachment_path_unavailable',503);
    const ref=item.source_ref||{},parts=String(ref.storage_path||'').split('/');
    if(parts.length!==4||parts[0]!=='cases'||parts[1]!==id||!UUID.test(parts[2])||!/^[a-f0-9]{64}$/i.test(parts[3])||parts[3]!==ref.sha256)throw new ReadError('asset_identity_mismatch',403);
    const mime=contentType(item.mime_type);if(!MIME.has(mime))throw new ReadError('preview_type_refused',415);
    // Same private bucket/path as _pa-portal.cjs. Owner JWT/RLS only: no public URL,
    // signed URL issuance, service role, or fallback after an ACL denial.
    const response=await request(SUPABASE+'/storage/v1/object/pa-portal-assets/'+parts.map(encodeURIComponent).join('/'),{token});
    const bytes=await boundedBytes(response);
    if(!validMagic(bytes,mime)||crypto.createHash('sha256').update(bytes).digest('hex')!==ref.sha256||ref.size!==undefined&&Number(ref.size)!==bytes.length)throw new ReadError('asset_identity_mismatch',409);
    return {bytes,mime};
  }
  const MAIL_ID=/^[A-Za-z0-9_-]{1,256}$/;
  const ATTACH_ID=/^[^\s\u0000-\u001f\\/]{1,1000}$/;
  async function mail(id,token){
    await readableCase(id,token);
    const [messages,links]=await Promise.all([
      allRows('pa_gmail_message_index',{inquiry_id:'eq.'+id,select:'*',order:'indexed_at.desc,gmail_message_id.asc'},token),
      allRows('pa_gmail_thread_links',{inquiry_id:'eq.'+id,select:'*'},token)
    ]);
    if(links.some(l=>l.inquiry_id!==id)||messages.some(m=>m.inquiry_id!==id||!MAIL_ID.test(m.gmail_message_id||'')||!links.some(l=>l.gmail_thread_id===m.gmail_thread_id))||new Set(messages.map(m=>m.gmail_message_id)).size!==messages.length)throw new ReadError('mail_binding_mismatch',403);
    messages.sort((a,b)=>mailTime(b)-mailTime(a)||a.gmail_message_id.localeCompare(b.gmail_message_id));
    return messages.map(m=>Object.fromEntries(['gmail_message_id','gmail_thread_id','inquiry_id','direction','from_address','to_addresses','cc_addresses','subject','sent_at','received_at','indexed_at','message_source','attachment_metadata','body_text','body_html','snippet'].filter(k=>m[k]!==undefined).map(k=>[k,m[k]])));
  }
  // PAUI-030: explicit read-through of approved links, never discovery or indexing.
  const mailTime=m=>{const value=Date.parse(m.received_at||m.sent_at||'');return Number.isFinite(value)?value:0;};
  async function approvedThread(id,threadId,token){
    if(!MAIL_ID.test(threadId||''))throw new ReadError('invalid_mail_identity',400);
    await readableCase(id,token);
    const owners=await allRows('pa_gmail_thread_links',{gmail_thread_id:'eq.'+threadId,select:'inquiry_id,gmail_thread_id'},token);
    if(!owners.length||owners.some(l=>l.inquiry_id!==id||l.gmail_thread_id!==threadId))throw new ReadError('mail_binding_mismatch',403);
  }
  async function liveMessageBinding(id,threadId,messageId,token){
    if(!MAIL_ID.test(messageId||''))throw new ReadError('invalid_mail_identity',400);
    await approvedThread(id,threadId,token);
    const indexes=await rows('pa_gmail_message_index',{gmail_message_id:'eq.'+messageId,select:'inquiry_id,gmail_thread_id,gmail_message_id',limit:2},token);
    if(indexes.length>1||indexes.some(m=>m.inquiry_id!==id||m.gmail_thread_id!==threadId||m.gmail_message_id!==messageId))throw new ReadError('mail_binding_mismatch',403);
    return {gmail_message_id:messageId,gmail_thread_id:threadId};
  }
  async function liveMessage(id,threadId,messageId,token){
    const raw=await boundProviderMessage(await liveMessageBinding(id,threadId,messageId,token));
    return {raw,fresh:provider.normalize(raw)};
  }
  async function liveMail(id,token){
    const saved=await mail(id,token);
    const links=await allRows('pa_gmail_thread_links',{inquiry_id:'eq.'+id,select:'inquiry_id,gmail_thread_id'},token);
    if(links.some(l=>l.inquiry_id!==id||!MAIL_ID.test(l.gmail_thread_id||'')))throw new ReadError('mail_binding_mismatch',403);
    const threads=[...new Set(links.map(l=>l.gmail_thread_id))],messages=[],checks=[];
    if(threads.length>30)throw new ReadError('incomplete_result',503);
    let total=0;
    for(const threadId of threads){
      try{
        await approvedThread(id,threadId,token);
        const thread=await providerRead(()=>provider.thread(threadId));
        if(thread.id!==threadId||!Array.isArray(thread.messages)||thread.messages.some(m=>m.threadId!==threadId||!MAIL_ID.test(m.id||''))||new Set(thread.messages.map(m=>m.id)).size!==thread.messages.length)throw new ReadError('mail_binding_mismatch',403);
        total+=thread.messages.length;if(total>500)throw new ReadError('incomplete_result',503);
        const indexes=thread.messages.length?await allRows('pa_gmail_message_index',{gmail_message_id:'in.('+thread.messages.map(m=>m.id).join(',')+')',select:'inquiry_id,gmail_thread_id,gmail_message_id'},token):[];
        if(indexes.some(m=>m.inquiry_id!==id||m.gmail_thread_id!==threadId||!thread.messages.some(r=>r.id===m.gmail_message_id))||new Set(indexes.map(m=>m.gmail_message_id)).size!==indexes.length)throw new ReadError('mail_binding_mismatch',403);
        const fresh=thread.messages.map(raw=>{
          const m=provider.normalize(raw),old=saved.find(r=>r.gmail_message_id===raw.id),indexed=indexes.some(r=>r.gmail_message_id===raw.id);
          return {gmail_message_id:raw.id,gmail_thread_id:threadId,inquiry_id:id,direction:m.direction,from_address:m.from_address,to_addresses:m.to_addresses,cc_addresses:m.cc_addresses,subject:m.subject,
            received_at:m.direction==='inbound'?m.occurred_at:null,sent_at:m.direction==='outbound'?m.occurred_at:null,indexed_at:old?.indexed_at||null,
            attachment_metadata:m.attachments.map(a=>({...a,id:a.part_id||a.id})),snippet:raw.snippet||'',read_route:'live',index_state:indexed?'indexed':'not_indexed',provider_checked:true};
        });
        messages.push(...fresh);checks.push({gmail_thread_id:threadId,status:fresh.some(m=>m.index_state==='not_indexed')?'index_gap':'current',provider_count:fresh.length,indexed_count:indexes.length});
      }catch(e){if(!(e instanceof ReadError))throw e;checks.push({gmail_thread_id:threadId,status:'unknown',code:e.code});}
    }
    // Retain saved rows from failed threads; never present partial reads as empty/latest.
    const ids=new Set(messages.map(m=>m.gmail_message_id));messages.push(...saved.filter(m=>!ids.has(m.gmail_message_id)));
    messages.sort((a,b)=>mailTime(b)-mailTime(a)||a.gmail_message_id.localeCompare(b.gmail_message_id));
    return {messages,checks,checked_at:new Date().toISOString(),status:!threads.length?'no_thread_links':checks.some(c=>c.status==='unknown')?'partial_unknown':checks.some(c=>c.status==='index_gap')?'index_gap':'linked_threads_current',unlinked_status:'not_checked',writes:false};
  }
  async function threadPreview(id,threadId,token){
    if(!MAIL_ID.test(threadId||''))throw new ReadError('invalid_mail_identity',400);
    await readableCase(id,token);
    const owners=await allRows('pa_gmail_thread_links',{gmail_thread_id:'eq.'+threadId,select:'inquiry_id,gmail_thread_id,conversation_role,link_source,linked_at'},token);
    if(owners.length>1||owners.some(l=>l.inquiry_id!==id||l.gmail_thread_id!==threadId))throw new ReadError('mail_binding_mismatch',403);
    const raw=await providerRead(()=>provider.thread(threadId));
    if(raw.id!==threadId||!Array.isArray(raw.messages)||!raw.messages.length||raw.messages.length>500
      ||raw.messages.some(m=>m.threadId!==threadId||!MAIL_ID.test(m.id||'')||m.labelIds?.some(l=>['DRAFT','SPAM','TRASH'].includes(l)))
      ||new Set(raw.messages.map(m=>m.id)).size!==raw.messages.length)throw new ReadError('mail_binding_mismatch',403);
    const messages=raw.messages.map(m=>{const v=provider.normalize(m);return {gmail_message_id:m.id,gmail_thread_id:threadId,inquiry_id:id,
      direction:v.direction,from_address:v.from_address,to_addresses:v.to_addresses,cc_addresses:v.cc_addresses,subject:v.subject,
      occurred_at:v.occurred_at,snippet:String(m.snippet||'').slice(0,500),attachment_count:v.attachments.length};});
    const indexes=await allRows('pa_gmail_message_index',{gmail_message_id:'in.('+messages.map(m=>m.gmail_message_id).join(',')+')',select:'inquiry_id,gmail_thread_id,gmail_message_id'},token);
    if(indexes.some(m=>m.inquiry_id!==id||m.gmail_thread_id!==threadId)||new Set(indexes.map(m=>m.gmail_message_id)).size!==indexes.length)throw new ReadError('mail_binding_mismatch',403);
    messages.sort((a,b)=>Date.parse(b.occurred_at)-Date.parse(a.occurred_at));
    // All linked threads are the input to legacy manualLink -> syncCase.
    // Partial reads cannot authorize a write or establish an exact write count.
    const current=await liveMail(id,token),all=new Map(current.messages.map(m=>[m.gmail_message_id,m]));
    for(const m of messages)all.set(m.gmail_message_id,m);
    return {gmail_thread_id:threadId,already_linked:owners.length===1,link:owners[0]||null,messages,
      target_indexed_count:indexes.length,target_missing_ids:messages.filter(m=>!indexes.some(i=>i.gmail_message_id===m.gmail_message_id)).map(m=>m.gmail_message_id),
      sync_thread_ids:[...new Set([...current.checks.map(c=>c.gmail_thread_id),threadId])],sync_message_count:all.size,
      sync_attachment_count:[...all.values()].reduce((n,m)=>n+(m.attachment_count??m.attachment_metadata?.length??0),0),
      preflight_complete:current.status!=='partial_unknown',checked_at:new Date().toISOString(),writes:false};
  }
  async function customerCandidates(id,token){
    await readableCase(id,token);
    const {customerQuery,relatedToCase,chooseCandidate,address}=require('./_pa-mail-candidates.cjs');
    const inquiries=await allRows('pa_inquiries',{deleted_at:'is.null',select:'id,email,event_name,inquiry_number'},token);
    const inquiry=inquiries.find(c=>c.id===id);if(!inquiry)throw new ReadError('case_not_readable',403);
    let query;try{query=customerQuery(inquiry.email);}catch{throw new ReadError('customer_email_unavailable',409);}
    const caseIds=inquiries.filter(c=>address(c.email)===address(inquiry.email)).map(c=>c.id);
    const found=await providerRead(()=>provider.searchThreads(query));
    const candidates=new Array(found.threads.length);let next=0,total=0;
    async function worker(){while(next<found.threads.length){const index=next++,item=found.threads[index],threadId=item.gmail_thread_id;
      try{
        const owners=await allRows('pa_gmail_thread_links',{gmail_thread_id:'eq.'+threadId,select:'inquiry_id,gmail_thread_id'},token);
        if(owners.length>1||owners.some(l=>l.inquiry_id!==id||l.gmail_thread_id!==threadId)){
          candidates[index]={...item,conflict:true,related:false,address_match:false};continue;
        }
        const raw=await providerRead(()=>provider.thread(threadId));
        if(raw.id!==threadId||!Array.isArray(raw.messages)||raw.messages.some(m=>m.threadId!==threadId||!MAIL_ID.test(m.id||''))
          ||new Set(raw.messages.map(m=>m.id)).size!==raw.messages.length)throw new ReadError('mail_binding_mismatch',403);
        total+=raw.messages.length;if(total>500)throw new ReadError('incomplete_result',503);
        const messages=raw.messages.filter(m=>!m.labelIds?.some(l=>['DRAFT','SPAM','TRASH'].includes(l))).map(provider.normalize);
        const participant=messages.some(m=>!m.reply_identity_invalid&&(address(m.from_address)===address(inquiry.email)||m.to_addresses.some(a=>address(a)===address(inquiry.email))));
        const sorted=[...messages].sort((a,b)=>Date.parse(b.occurred_at)-Date.parse(a.occurred_at));
        candidates[index]={...item,subject:sorted[0]?.subject||'',latest_at:sorted[0]?.occurred_at||null,message_count:messages.length,
          related:relatedToCase(inquiry,messages),address_match:participant,already_linked:owners.length===1,conflict:false};
      }catch{candidates[index]={...item,unknown:true,related:false,address_match:false};}
    }}
    await Promise.all([worker(),worker()]);
    const truncated=found.truncated||candidates.some(c=>c.unknown);
    return {customer_email:inquiry.email,matching_case_count:caseIds.length,candidates,truncated,
      auto_selected_thread_id:chooseCandidate({inquiry,caseIds,candidates,truncated}),checked_at:new Date().toISOString(),writes:false};
  }
  function validateMailFile(metadata,item,downloadOnly=false){
    const mime=contentType(metadata.mime_type),bytes=item.bytes;
    if(!downloadOnly&&!MIME.has(mime))throw new ReadError('preview_type_refused',415);
    if(!Buffer.isBuffer(bytes)||bytes.length>MAX_BYTES)throw new ReadError('file_too_large',413);
    if(contentType(item.mime)!==mime||((!downloadOnly||MIME.has(mime))&&!validMagic(bytes,mime))||metadata.size!==undefined&&Number(metadata.size)!==bytes.length)throw new ReadError('asset_identity_mismatch',409);
    return {bytes,mime};
  }
  async function mailMessage(id,messageId,token,{includeBody=false}={}){
    if(!MAIL_ID.test(messageId||''))throw new ReadError('invalid_mail_identity',400);
    await readableCase(id,token);
    // Some deployments do not store bodies in the index. Read the complete row
    // only for the requested body; attachment reads need just the binding and metadata.
    const matches=await rows('pa_gmail_message_index',{gmail_message_id:'eq.'+messageId,
      select:includeBody?'*':'gmail_message_id,inquiry_id,gmail_thread_id,direction,attachment_metadata',limit:2},token);
    const message=matches[0];
    if(matches.length!==1||message.gmail_message_id!==messageId||message.inquiry_id!==id
      ||!MAIL_ID.test(message.gmail_thread_id||''))throw new ReadError('mail_binding_mismatch',403);
    const owners=await allRows('pa_gmail_thread_links',{gmail_thread_id:'eq.'+message.gmail_thread_id,select:'inquiry_id,gmail_thread_id'},token);
    if(!owners.length||owners.some(l=>l.inquiry_id!==id||l.gmail_thread_id!==message.gmail_thread_id))throw new ReadError('mail_binding_mismatch',403);
    return message;
  }
  async function providerRead(fn){
    try{return await fn();}catch(e){
      if(e instanceof ReadError)throw e;
      const code=String(e.message||'');
      if(['mail_binding_mismatch','attachment_mail_mismatch'].includes(code))throw new ReadError(code,403);
      if(code==='asset_identity_mismatch')throw new ReadError(code,409);
      if(code==='gmail_read_404')throw new ReadError('not_found',404);
      if(code==='gmail_read_403')throw new ReadError('provider_read_denied',403);
      throw new ReadError(code==='gmail_not_configured'?'gmail_not_configured':'provider_read_failed',503);
    }
  }
  async function boundProviderMessage(message){
    const raw=await providerRead(()=>provider.message(message.gmail_message_id));
    if(raw.id!==message.gmail_message_id||raw.threadId!==message.gmail_thread_id)throw new ReadError('mail_binding_mismatch',403);
    return raw;
  }
  async function mailOriginal(message,res){
    const original=await providerRead(()=>provider.original(message.gmail_message_id));
    if(original.id!==message.gmail_message_id||original.threadId!==message.gmail_thread_id)
      throw new ReadError('mail_binding_mismatch',403);
    if(typeof original.raw!=='string'||!original.raw)throw new ReadError('invalid_read_response',503);
    if(original.raw.length>Math.ceil(MAX_ORIGINAL_MAIL_BYTES*4/3)+4)throw new ReadError('file_too_large',413);
    if(!/^[A-Za-z0-9_-]+={0,2}$/u.test(original.raw))throw new ReadError('invalid_read_response',503);
    const bytes=Buffer.from(original.raw,'base64url');
    if(bytes.length>MAX_ORIGINAL_MAIL_BYTES)throw new ReadError('file_too_large',413);
    if(!bytes.length||bytes.toString('base64url')!==original.raw.replace(/=+$/u,''))throw new ReadError('invalid_read_response',503);
    res.setHeader('Content-Type','application/octet-stream');
    res.setHeader('Content-Disposition','attachment; filename="gmail-original.eml"');
    return res.end(bytes);
  }
  async function sentEstimates(id,token){
    await readableCase(id,token);
    const links=await allRows('pa_gmail_thread_links',{inquiry_id:'eq.'+id,select:'*'},token);
    if(links.some(l=>l.inquiry_id!==id||!MAIL_ID.test(l.gmail_thread_id||'')))throw new ReadError('mail_binding_mismatch',403);
    const threads=[...new Set(links.map(l=>l.gmail_thread_id))],messages=[],unknown=[];
    if(threads.length>30)throw new ReadError('incomplete_result',503);
    for(const threadId of threads){
      // Check all ownership rows with the same Owner JWT, before Provider reads.
      const owners=await allRows('pa_gmail_thread_links',{gmail_thread_id:'eq.'+threadId,select:'inquiry_id,gmail_thread_id'},token);
      if(!owners.length||owners.some(l=>l.inquiry_id!==id||l.gmail_thread_id!==threadId)){unknown.push({gmail_thread_id:threadId,code:'ambiguous_thread_binding'});continue;}
      const thread=await providerRead(()=>provider.thread(threadId));
      if(thread.id!==threadId||!Array.isArray(thread.messages)||thread.messages.length>500)throw new ReadError('mail_binding_mismatch',403);
      for(const raw of thread.messages){
        if(raw.threadId!==threadId||!MAIL_ID.test(raw.id||''))throw new ReadError('mail_binding_mismatch',403);
        if(!raw.labelIds?.includes('SENT'))continue;
        const m=provider.normalize(raw);
        if(m.direction!=='outbound')continue;
        // Gmail attachment resource tokens can change between threads.get and
        // messages.get. A MIME part ID is stable inside the exact bound message.
        const pdfs=m.attachments.filter(a=>a.mime_type==='application/pdf'&&/\u898b\u7a4d|estimate|quotation|quote/iu.test(a.original_filename||a.filename||''))
          .map(a=>({...a,id:a.part_id||a.id}));
        if(!pdfs.length)continue;
        const indexed=await allRows('pa_gmail_message_index',{gmail_message_id:'eq.'+raw.id,select:'inquiry_id,gmail_thread_id,gmail_message_id'},token);
        if(indexed.length>1||indexed.some(r=>r.inquiry_id!==id||r.gmail_thread_id!==threadId)){unknown.push({gmail_thread_id:threadId,code:'mail_index_conflict'});continue;}
        messages.push({gmail_message_id:raw.id,gmail_thread_id:threadId,inquiry_id:id,direction:'outbound',subject:m.subject,sent_at:m.occurred_at,to_addresses:m.to_addresses,attachment_metadata:pdfs,history_only:true,validity:'unknown',registration:'unverified'});
      }
    }
    if(new Set(messages.map(m=>m.gmail_message_id)).size!==messages.length)throw new ReadError('mail_binding_mismatch',403);
    return {messages,unknown,history_only:true};
  }
  async function mailAttachment(id,messageId,attachmentId,token,portalAsset,downloadOnly=false){
    if(!ATTACH_ID.test(attachmentId||''))throw new ReadError('invalid_attachment_identity',400);
    const message=await mailMessage(id,messageId,token);
    const hasCanonicalIdentity=portalAsset&&(portalAsset.source_provider!=null||portalAsset.gmail_part_id!=null||portalAsset.canonical_attachment_key!=null);
    let partId;
    if(hasCanonicalIdentity){
      // Provider attachment tokens can rotate. A saved canonical part remains bound to this message.
      partId=portalAsset.gmail_part_id;
      const key=canonicalAssetKey(messageId,partId);
      if(portalAsset.source_provider!=='gmail'||!key||key!==portalAsset.canonical_attachment_key)throw new ReadError('asset_identity_mismatch',409);
    }
    const matches=(Array.isArray(message.attachment_metadata)?message.attachment_metadata:[]).filter(a=>partId?a.part_id===partId:String(a.id||a.gmail_attachment_id||a.part_id||'')===attachmentId);
    if(matches.length!==1)throw new ReadError('attachment_mail_mismatch',403);
    const metadata=matches[0],mime=contentType(metadata.mime_type);
    if(!downloadOnly&&!MIME.has(mime))throw new ReadError('preview_type_refused',415);
    if(portalAsset&&(mime!==contentType(portalAsset.mime_type)
      ||portalAsset.source_byte_size!=null&&Number(metadata.size)!==Number(portalAsset.source_byte_size)))throw new ReadError('asset_identity_mismatch',409);
    const item=readMailAttachment
      ? await readMailAttachment({caseId:id,messageId,attachmentId,partId,metadata,token})
      : await providerRead(async()=>provider.attachment({messageId,metadata,partId,raw:await boundProviderMessage(message)}));
    const bytes=item.bytes;
    if(!Buffer.isBuffer(bytes)||bytes.length>MAX_BYTES)throw new ReadError('file_too_large',413);
    if(contentType(item.mime)!==mime||((!downloadOnly||MIME.has(mime))&&!validMagic(bytes,mime))||metadata.size!==undefined&&Number(metadata.size)!==bytes.length)throw new ReadError('asset_identity_mismatch',409);
    if(portalAsset?.source_content_sha256!=null&&crypto.createHash('sha256').update(bytes).digest('hex')!==portalAsset.source_content_sha256)throw new ReadError('asset_identity_mismatch',409);
    return {bytes,mime};
  }
  async function verifiedIntakeAttachment(id,deliveryId,partIndex,token){
    if(!/^[0-9]$/.test(partIndex))throw new ReadError('invalid_attachment_identity',400);
    await readableCase(id,token);
    const found=await rows('pa_email_deliveries',{id:'eq.'+assertId(deliveryId),inquiry_id:'eq.'+id,
      message_type:'eq.content_hearing_follow_up',status:'eq.sent',attachment_readback_state:'eq.verified',
      select:'id,inquiry_id,gmail_message_id,gmail_thread_id,attachment_manifest,attachment_matches',limit:2},token);
    const row=found[0],expected=row?.attachment_manifest?.files?.[Number(partIndex)],ref=row?.attachment_matches?.[Number(partIndex)];
    if(found.length!==1||row.id!==deliveryId||row.inquiry_id!==id||!expected||!ATTACH_ID.test(ref||''))throw new ReadError('attachment_mail_mismatch',403);
    const message=await mailMessage(id,row.gmail_message_id,token);
    if(message.gmail_thread_id!==row.gmail_thread_id||message.direction!=='outbound')throw new ReadError('attachment_mail_mismatch',403);
    const metadata=(message.attachment_metadata||[]).filter(item=>item.id===ref);
    if(metadata.length!==1||metadata[0].mime_type!==expected.mime_type||Number(metadata[0].size)!==expected.size){
      throw new ReadError('asset_identity_mismatch',409);
    }
    const original=await providerRead(async()=>provider.attachment({messageId:row.gmail_message_id,metadata:metadata[0],raw:await boundProviderMessage(message)}));
    if(!Buffer.isBuffer(original.bytes)||original.bytes.length!==expected.size||original.mime!==expected.mime_type
      ||crypto.createHash('sha256').update(original.bytes).digest('hex')!==expected.sha256)throw new ReadError('asset_identity_mismatch',409);
    return original;
  }
  async function commercial(id,token){
    await readableCase(id,token);
    const read=(table,select,order)=>allRows(table,{inquiry_id:'eq.'+id,select,order},token);
    const [estimates,documents,offers,billings]=await Promise.all([
      read('pa_estimate_revisions','id,inquiry_id,revision_number,issued_at,amount_minor,currency,document_id','issued_at.desc,id.asc'),
      read('pa_commercial_documents','id,inquiry_id,original_filename,mime_type,sha256,created_at','created_at.desc,id.asc'),
      read('pa_contract_offers','id,inquiry_id,version,issued_at,expires_at','version.desc,id.asc'),
      read('pa_billings','id,inquiry_id,invoice_policy,invoice_delivery_state,due_date,customer_planned_payment_on,created_at','created_at.desc,id.asc')
    ]);
    if([...estimates,...documents,...offers,...billings].some(r=>r.inquiry_id!==id))throw new ReadError('case_binding_mismatch',403);
    // Metadata projection only. No inferred contract state or delivery authority.
    return {estimates,documents,offers,billings,read_projection:true};
  }
  // Traverse the same case-scoped, RLS-protected reads used by the desk.
  // Per-case failures remain visible rather than being reported as empty.
  async function globalCaseItems(kind,token){
    const cases=await allRows('pa_inquiries',{select:'id,event_name,inquiry_number',deleted_at:'is.null',order:'id.asc'},token);
    if(cases.some(c=>!UUID.test(c.id||''))||new Set(cases.map(c=>c.id)).size!==cases.length)throw new ReadError('invalid_read_response',503);
    const entries=[],failures=[];let cursor=0;
    const work=async()=>{
      for(;;){
        const index=cursor++;if(index>=cases.length)return;const c=cases[index];
        const base={case_id:c.id,case_name:c.event_name||c.inquiry_number||'案件',inquiry_number:c.inquiry_number||null};
        if(kind==='mail'){
          try{
            const messages=await mail(c.id,token);
            for(const m of messages)if(m.direction==='inbound')entries.push({...base,kind:'mail',message_id:m.gmail_message_id,
              subject:m.subject||'',occurred_at:m.received_at||m.sent_at||null,from:m.from_address||'',attachment_count:Array.isArray(m.attachment_metadata)?m.attachment_metadata.length:null});
          }catch{failures.push({...base,source:'mail'});}
        }else{
          const [mailResult,commercialResult,materialResult]=await Promise.allSettled([mail(c.id,token),commercial(c.id,token),materials(c.id,token)]);
          if(mailResult.status==='fulfilled')for(const m of mailResult.value)for(const a of Array.isArray(m.attachment_metadata)?m.attachment_metadata:[])
            entries.push({...base,kind:'mail_attachment',name:a.original_filename||a.filename||'添付名未取得',occurred_at:m.received_at||m.sent_at||null});
          else failures.push({...base,source:'mail_attachments'});
          if(commercialResult.status==='fulfilled')for(const d of commercialResult.value.documents)
            entries.push({...base,kind:'commercial_document',name:d.original_filename||'原本名未取得',occurred_at:d.created_at||null});
          else failures.push({...base,source:'commercial_documents'});
          if(materialResult.status==='fulfilled'){
            for(const card of materialResult.value.cards)for(const version of card.versions||[])
              entries.push({...base,kind:'portal_version',name:version.display_filename||card.title||'資料名未取得',occurred_at:version.source_created_at||version.created_at||null});
            for(const photo of materialResult.value.photos)entries.push({...base,kind:'portal_photo',name:photo.display_filename||photo.caption||'画像名未取得',occurred_at:photo.source_created_at||photo.created_at||null});
          }else failures.push({...base,source:'portal_materials'});
        }
      }
    };
    await Promise.all(Array.from({length:Math.min(4,cases.length)},work));
    entries.sort((a,b)=>String(b.occurred_at||'').localeCompare(String(a.occurred_at||''))||a.case_id.localeCompare(b.case_id));
    return {entries,failures,case_count:cases.length,complete:failures.length===0,scope:'readable_non_deleted_cases'};
  }
  async function document(id,documentId,token){
    await readableCase(id,token);assertId(documentId);
    const found=await rows('pa_commercial_documents',{id:'eq.'+documentId,inquiry_id:'eq.'+id,select:'id,inquiry_id,mime_type,content,sha256',limit:2},token);
    if(found.length!==1||found[0].id!==documentId||found[0].inquiry_id!==id)throw new ReadError('asset_case_mismatch',403);
    const item=found[0],mime=contentType(item.mime_type);
    if(!MIME.has(mime))throw new ReadError('preview_type_refused',415);
    if(typeof item.content!=='string'||!/^\\x(?:[a-f0-9]{2})+$/i.test(item.content)||item.content.length>MAX_BYTES*2+2)throw new ReadError('asset_identity_mismatch',409);
    const bytes=Buffer.from(item.content.slice(2),'hex');
    if(!validMagic(bytes,mime)||crypto.createHash('sha256').update(bytes).digest('hex')!==item.sha256)throw new ReadError('asset_identity_mismatch',409);
    return {bytes,mime};
  }
  return async(req,res)=>{
    res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    const send=(value,status=200)=>{res.statusCode=status;res.setHeader('Content-Type','application/json; charset=utf-8');return res.end(JSON.stringify(value));};
    try{
      if(req.method!=='GET')throw new ReadError('read_only',405);
      const q=new URL(req.url,'https://ara-tech.cc');
      if([...q.searchParams.keys()].some(k=>k!=='path')||q.searchParams.getAll('path').length!==1)throw new ReadError('query_refused',400);
      const route=q.searchParams.get('path');
      if(!route?.startsWith('/data/')||route.includes('?')||route.includes('#'))throw new ReadError('route_refused',403);
      const u={pathname:route},segments=route.split('/').filter(Boolean).map(decodeURIComponent);
      if(req.headers['sec-fetch-site']==='cross-site')throw new ReadError('origin_refused',403);
      if(req.headers.origin&&req.headers.origin!=='https://'+req.headers.host)throw new ReadError('origin_refused',403);
      const token=req.headers.authorization;
      const authStart=performance.now();
      await admin(token);
      const dataStart=performance.now();
      let result;
        if(u.pathname==='/data/cases'){
          const [cases,progress]=await Promise.all([allRows('pa_inquiries',{select:'*',deleted_at:'is.null',order:'id.asc'},token),allRows('pa_case_progress',{select:'*',order:'inquiry_id.asc'},token)]);
          res.setHeader('Server-Timing', `auth;dur=${Math.round(dataStart-authStart)}, data;dur=${Math.round(performance.now()-dataStart)}`);
          result={cases:cases.map(item=>routineCases.has(item.inquiry_number)&&item.submission_source==='manual'
            ? {...item,desk_schedule_only:true}
            : item),progress};
        }else if(u.pathname==='/data/global-mail')result=await globalCaseItems('mail',token);
        else if(u.pathname==='/data/global-materials')result=await globalCaseItems('materials',token);
        else if(segments.length===4&&segments[1]==='case'&&segments[3]==='mail-sync'){
          const id=assertId(segments[2]);await readableCase(id,token);
          const found=await rows('paui041_mail_sync_state',{inquiry_id:'eq.'+id,select:'inquiry_id,state',limit:2},token);
          if(found.length>1||found.some(r=>r.inquiry_id!==id))throw new ReadError('case_binding_mismatch',403);
          const saved=found[0]?.state?.linked_sync,complete=saved?.complete===true&&saved.scope==='existing_linked_threads'&&Number.isFinite(Date.parse(saved.checked_at));
          if(saved&&(!Array.isArray(saved.thread_ids)||saved.thread_ids.some(t=>!MAIL_ID.test(t))||!Number.isInteger(saved.message_count)||saved.message_count<0))throw new ReadError('invalid_read_response',503);
          result={inquiry_id:id,scope:'existing_linked_threads',complete,last_success_at:complete?saved.checked_at:null,thread_ids:saved?.thread_ids||[],message_count:saved?.message_count||0};
        }else if(u.pathname==='/data/attention')result=await allRows('pa_case_mail_attention',{select:'*',order:'inquiry_id.asc'},token);
        else if(u.pathname==='/data/closed-followups')result=validateClosedFollowups(await allRows('paui139_closed_reply_action',{select:'inquiry_id,pending,unverified,reply_source_id,dispatch_operation,revision',order:'inquiry_id.asc'},token));
        else if(segments.length===3&&segments[1]==='mail')result=await mail(assertId(segments[2]),token);
        else if(segments.length===3&&segments[1]==='mail-live')result=await liveMail(assertId(segments[2]),token);
        else if(segments.length===3&&segments[1]==='mail-candidates')result=await customerCandidates(assertId(segments[2]),token);
        else if(segments.length===4&&segments[1]==='mail-thread-preview')result=await threadPreview(assertId(segments[2]),segments[3],token);
        else if(segments.length===5&&segments[1]==='mail-live-body'){
          const {fresh}=await liveMessage(assertId(segments[2]),segments[3],segments[4],token);
          result={gmail_message_id:segments[4],inquiry_id:segments[2],...mailBodyProjection(fresh),source:'gmail'};
        }
        else if(segments.length===5&&segments[1]==='mail-live-original')
          return await mailOriginal(await liveMessageBinding(assertId(segments[2]),segments[3],segments[4],token),res);
        else if(segments.length===4&&segments[1]==='mail-original')
          return await mailOriginal(await mailMessage(assertId(segments[2]),segments[3],token),res);
        else if(segments.length===6&&(segments[1]==='mail-live-attachment'||segments[1]==='mail-live-attachment-download')){
          const downloadOnly=segments[1]==='mail-live-attachment-download';
          if(!ATTACH_ID.test(segments[5]||''))throw new ReadError('invalid_attachment_identity',400);
          const {raw,fresh}=await liveMessage(assertId(segments[2]),segments[3],segments[4],token);
          const matches=fresh.attachments.filter(a=>(a.part_id||a.id)===segments[5]);
          if(matches.length!==1)throw new ReadError('attachment_mail_mismatch',403);
          const item=validateMailFile(matches[0],await providerRead(()=>provider.attachment({messageId:segments[4],metadata:matches[0],raw})),downloadOnly);
          if(downloadOnly){res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment');res.setHeader('X-Content-Type-Options','nosniff');}else res.setHeader('Content-Type',item.mime);return res.end(item.bytes);
        }
        else if(segments.length===4&&segments[1]==='mail-body'){
          const message=await mailMessage(assertId(segments[2]),segments[3],token,{includeBody:true});
          const saved=mailBodyProjection(message,{stored:true});
          if(saved.body_state==='ready'){
            result={gmail_message_id:message.gmail_message_id,...saved,source:'saved'};
          }else{
            try {
              const fresh=provider.normalize(await boundProviderMessage(message));
              result={gmail_message_id:message.gmail_message_id,...mailBodyProjection(fresh),source:'gmail'};
            }catch(error){
              if(saved.body_state!=='partial'||error.status===403)throw error;
              result={gmail_message_id:message.gmail_message_id,...saved,source:'saved'};
            }
          }
        }
        else if(segments.length===4&&segments[1]==='mail-intake-reply'){
          const id=assertId(segments[2]),deliveryId=assertId(segments[3]);
          const cases=await rows('pa_inquiries',{id:'eq.'+id,deleted_at:'is.null',
            select:'id,email,submission_source,status',limit:2},token);
          if(cases.length!==1||cases[0].id!==id)throw new ReadError('case_not_readable',403);
          const {readIntakeReplyContext}=require('./_pa-gmail.cjs');
          try {
            const context=await readIntakeReplyContext({inquiry:cases[0],deliveryId,
              readRows:(table,query)=>rows(table,Object.fromEntries(query),token),
              readMessage:messageId=>providerRead(()=>provider.message(messageId))});
            result={context,read_only:true,sample_html:require('./_pa-mail.cjs').buildCustomerHtml('表示確認用のサンプル本文です。')};
          } catch(error) {
            if(['intake_follow_up_not_linkable','reply_target_unavailable','ambiguous_thread_link','primary_conversation_exists','reply_attribution_conflict'].includes(error.message)){
              throw new ReadError('intake_follow_up_not_linkable',409);
            }
            throw error;
          }
        }
        else if(segments.length===4&&segments[1]==='mail-delivery-html'){
          const id=assertId(segments[2]),deliveryId=assertId(segments[3]);
          await readableCase(id,token);
          const records=await rows('pa_email_deliveries',{
            id:'eq.'+deliveryId,inquiry_id:'eq.'+id,status:'eq.sent',
            select:'id,inquiry_id,message_type,status,body,error_summary',limit:2
          },token);
          const row=records[0];
          if(records.length!==1||row.id!==deliveryId||row.inquiry_id!==id||row.status!=='sent'||row.error_summary||
              !['customer_receipt','content_hearing_follow_up'].includes(row.message_type)||!row.body?.trim()){
            throw new ReadError('delivery_html_unavailable',404);
          }
          result={inquiry_id:id,delivery_id:deliveryId,body_html:require('./_pa-mail.cjs').buildCustomerHtml(row.body),source:'delivery_template'};
        }
        else if(segments.length===3&&segments[1]==='sent-estimates')result=await sentEstimates(assertId(segments[2]),token);
        else if(segments.length===5&&segments[1]==='sent-estimate-attachment'){
          const id=assertId(segments[2]);
          if(!MAIL_ID.test(segments[3])||!ATTACH_ID.test(segments[4]))throw new ReadError('invalid_attachment_identity',400);
          const history=await sentEstimates(id,token),message=history.messages.find(m=>m.gmail_message_id===segments[3]);
          const matches=message?.attachment_metadata.filter(a=>a.id===segments[4])||[];
          if(matches.length!==1)throw new ReadError('attachment_mail_mismatch',403);
          const raw=await boundProviderMessage(message);
          if(!raw.labelIds?.includes('SENT'))throw new ReadError('mail_binding_mismatch',403);
          const item=await providerRead(()=>provider.attachment({messageId:message.gmail_message_id,metadata:matches[0],raw}));
          if(!Buffer.isBuffer(item.bytes)||item.bytes.length>MAX_BYTES||item.mime!=='application/pdf'||!validMagic(item.bytes,item.mime)||item.bytes.length!==Number(matches[0].size))throw new ReadError('asset_identity_mismatch',409);
          res.setHeader('Content-Type',item.mime);return res.end(item.bytes);
        }
        else if(segments.length===5&&segments[1]==='mail-attachment-download'){
          const item=await mailAttachment(assertId(segments[2]),segments[3],segments[4],token,undefined,true);
          res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment');res.setHeader('X-Content-Type-Options','nosniff');return res.end(item.bytes);
        }
        else if(segments.length===5&&segments[1]==='mail-attachment'){
          const item=await mailAttachment(assertId(segments[2]),segments[3],segments[4],token);
          res.setHeader('Content-Type',item.mime);return res.end(item.bytes);
        }
        else if((segments.length===5||segments.length===6&&segments[5]==='preview')&&segments[1]==='mail-intake-attachment'){
          const {bytes,mime}=await verifiedIntakeAttachment(assertId(segments[2]),segments[3],segments[4],token);
          if(segments.length===6){
            if(!MIME.has(mime)||!validMagic(bytes,mime))throw new ReadError('preview_type_refused',415);
            res.setHeader('Content-Type',mime);
          }else{
            res.setHeader('Content-Type','application/octet-stream');res.setHeader('Content-Disposition','attachment');
          }
          return res.end(bytes);
        }
        else if(segments.length===4&&segments[1]==='case'&&BASIC[segments[3]]){
          const id=assertId(segments[2]),[table,select,order]=BASIC[segments[3]];
          await readableCase(id,token);result=await allRows(table,{select,inquiry_id:'eq.'+id,order},token);
          if(segments[3]==='closed-followup')result=validateClosedFollowups(result,id);
          if(segments[3]==='deliveries'){
            if(result.some(row=>row.inquiry_id!==id))throw new ReadError('case_binding_mismatch',403);
            // Other templates can contain private action URLs. Their subject and delivery status suffice here.
            result=result.map(({body,...row})=>({...row,body:['customer_receipt','internal_new_inquiry'].includes(row.message_type)||
              row.message_type==='content_hearing_follow_up'&&row.status==='sent'?body:undefined}));
          }
        }else if(segments.length===3&&segments[1]==='commercial'){result=await commercial(assertId(segments[2]),token);
        }else if(segments.length===3&&segments[1]==='materials')result=await materials(assertId(segments[2]),token);
        else if(segments.length===5&&segments[1]==='material'){
          const item=await asset(assertId(segments[2]),segments[3],segments[4],token);
          res.setHeader('Content-Type',item.mime);return res.end(item.bytes);
        }else if(segments.length===4&&segments[1]==='document'){
          const item=await document(assertId(segments[2]),segments[3],token);
          res.setHeader('Content-Type',item.mime);return res.end(item.bytes);
        }else throw new ReadError('route_refused',403);
      return send({ok:true,result});
    }catch(e){const error=e instanceof ReadError?e:new ReadError('read_unavailable',503);return send({ok:false,code:error.code},error.status);}
  };
}
module.exports={createReadHandler,ReadError,publicKey,parsePublicConfig};
