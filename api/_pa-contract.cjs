const crypto=require('node:crypto');
const mail=require('./_pa-mail.cjs');
const gmail=require('./_pa-gmail.cjs');
const pdf=require('./_pa-contract-pdf.cjs');
const {requireContractOperations,requireContractDisplay}=require('./_pa-contract-operations.cjs');
const {receiptBody}=require('./_pa-contract-display.cjs');
const {issuanceTermsV4:issuanceTerms}=require('./_pa-contract-terms.cjs');
const TOKEN=/^[a-f0-9]{64}$/;
const SAFE=new Set(['not_authorized','case_unavailable','case_changed','quote_case_mismatch','quote_identity_mismatch','invalid_contract','invalid_link','revoked_link','expired_link','contract_changed','consent_required','receipt_unavailable','delivery_replay','delivery_in_progress','resend_ack_required','invalid_payment_date','payment_calendar_unavailable','related_document_invalid','related_documents_too_large']);
for(const code of ['related_index_unavailable','related_link_unavailable','related_gmail_not_found','related_gmail_unavailable','related_pdf_unavailable'])SAFE.add(code);
const uuid=v=>{if(!mail.isUuid(v))throw Error('invalid_contract');return v;};
const text=(v,max)=>{const s=String(v||'').trim();if(!s||s.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(s))throw Error('invalid_contract');return s;};
const orderScope=input=>{
 const s=input.order_scope;if(!s||typeof s!=='object'||Array.isArray(s))throw Error('invalid_contract');
 return {performance_time:text(s.performance_time,120),venue:text(s.venue,1000),services:text(s.services,5000)};
};
const scopeSummary=s=>`本番時間：${s.performance_time}\n会場：${s.venue}\n業務内容：${s.services}`;
const fromBytea=v=>{if(typeof v!=='string'||!/^\\x[0-9a-f]+$/i.test(v))throw Error('quote_missing');return Buffer.from(v.slice(2),'hex');};
const address=v=>String(v||'').trim().match(/<?([^<>\s,;]+@[^<>\s,;]+)>?/u)?.[1]?.toLowerCase()||'';
const FORMAL_SNAPSHOT_VERSION='PA-FORMAL-V5-20260914-1';
const publicDocument=d=>{
 if(!d||typeof d!=='object'||Array.isArray(d))throw Error('invalid_link');
 const filename=String(d.original_filename||d.filename||'').trim(),sha256=String(d.sha256||'').trim();
 if(!filename||!`${sha256}`.match(/^[a-f0-9]{64}$/u))throw Error('invalid_link');
 return {filename,mime_type:String(d.mime_type||'application/pdf'),sha256,size:Number(d.size)||null};
};
const normalizeSnapshot=s=>{
 if(!s||typeof s!=='object'||Array.isArray(s))throw Error('invalid_link');
 const marker=s.snapshot_schema_version;
 if(marker!=null&&marker!==FORMAL_SNAPSHOT_VERSION)throw Error('invalid_link');
 const current=marker===FORMAL_SNAPSHOT_VERSION;
 const event=current?s.case||{}:{event_name:s.event_name,event_date:s.event_date,event_time:s.order_scope?.performance_time||null,venue:s.order_scope?.venue||'',service_scope:s.order_scope?.services||s.request_summary||''};
 const customer=current?s.customer||{}:{organization:'',department:null,contact_name:s.confirmer_name||s.customer_name,display_name:s.customer_name};
 const estimate=current?s.estimate||{}:{revision_number:s.estimate_revision_number,amount_minor:s.amount??s.amount_minor,currency:s.currency||'JPY',original_filename:s.quote?.filename,mime_type:s.quote?.mime_type,sha256:s.quote?.sha256,sent_at:null};
 const terms=current?s.terms||{}:{terms_version:s.terms_version,payment_due_date:s.payment_due_date,payment_summary:s.payment_summary,payment_terms:s.payment_terms,cancellation_terms:s.cancellation_terms,cancellation_bands:s.cancellation_bands,business_terms:s.business_terms,other_terms_sections:s.other_terms_sections,terms_text:s.terms_text};
 const issuance=current?s.issuance||{}:{issued_at:s.issued_at,expires_at:s.expires_at};
 const acceptance=s.acceptance||{confirmer_name:s.confirmer_name||'',confirmed_at:s.confirmed_at||null,agreed:s.agreed===true};
 const amount=Number(estimate.amount_minor);
 if(!String(event.event_name||'').trim()||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u.test(String(event.event_date||''))
  ||!String(customer.display_name||customer.contact_name||'').trim()||!Number.isSafeInteger(amount)||amount<=0
  ||!String(event.service_scope||'').trim()||!String(terms.payment_terms||'').trim()||!String(terms.cancellation_terms||'').trim())throw Error('invalid_link');
 const quote=publicDocument(estimate);
 const quoteScope=pdf.boundQuoteScope(s);
 const serviceScope=quoteScope?pdf.BOUND_ESTIMATE_SCOPE:String(event.service_scope);
 const related=Array.isArray(s.related_documents)?s.related_documents.map(publicDocument):[];
 const profiled=current&&Boolean(terms.contract_type);
 if(profiled&&(!['PA_EVENT','EQUIPMENT_RENTAL'].includes(terms.contract_type)||!terms.confirmation_title||!terms.terms_title
  ||pdf.sha(String(terms.terms_text||''))!==terms.terms_sha256))throw Error('invalid_link');
 return {
  snapshot_schema_version:marker||'legacy',presentation_version:profiled?6:current?5:Number(s.presentation_version)||null,
  confirmation_mode:s.confirmation_mode||'LEGACY',
  ...(quoteScope&&{customer_acknowledgement:{quote_scope:quoteScope,
    ...(profiled&&s.customer_acknowledgement?.special_notes&&{special_notes:s.customer_acknowledgement.special_notes})}}),
  case:{event_name:String(event.event_name),event_date:String(event.event_date),event_time:event.event_time?String(event.event_time):null,venue:String(event.venue||''),service_scope:serviceScope},
  customer:{organization:String(customer.organization||''),department:customer.department?String(customer.department):null,contact_name:String(customer.contact_name||''),display_name:String(customer.display_name||customer.contact_name)},
  estimate:{revision_number:Number(estimate.revision_number)||null,amount_minor:amount,currency:String(estimate.currency||'JPY'),original_filename:quote.filename,mime_type:quote.mime_type,sha256:quote.sha256,sent_at:estimate.sent_at||null},
  terms:{...(profiled&&{contract_type:terms.contract_type,confirmation_title:terms.confirmation_title,terms_title:terms.terms_title,
   terms_sha256:terms.terms_sha256,cancellation_basis_date:terms.cancellation_basis_date,payment_basis_date:terms.payment_basis_date,
   payment_nominal_due_date:terms.payment_nominal_due_date}),terms_version:String(terms.terms_version||''),payment_due_date:terms.payment_due_date||null,payment_summary:String(terms.payment_summary||''),payment_terms:String(terms.payment_terms),banking_day_treatment:String(terms.banking_day_treatment||''),transfer_fee_terms:String(terms.transfer_fee_terms||''),cancellation_terms:String(terms.cancellation_terms),cancellation_bands:Array.isArray(terms.cancellation_bands)?terms.cancellation_bands:[],weather_change_terms:String(terms.weather_change_terms||''),invoice_terms:String(terms.invoice_terms||''),payment_consult_terms:String(terms.payment_consult_terms||''),business_terms:String(terms.business_terms||''),other_terms_sections:Array.isArray(terms.other_terms_sections)?terms.other_terms_sections.map(section=>({title:String(section?.title||''),text:String(section?.text||'')})):[],terms_text:String(terms.terms_text||'')},
  issuance:{issued_at:issuance.issued_at||null,expires_at:issuance.expires_at||null},
  acceptance:{confirmer_name:String(acceptance.confirmer_name||''),confirmed_at:acceptance.confirmed_at||null,agreed:acceptance.agreed===true},
  event_name:String(event.event_name),event_date:String(event.event_date),customer_name:String(customer.display_name||customer.contact_name),confirmer_name:String(acceptance.confirmer_name||customer.contact_name||''),amount,currency:String(estimate.currency||'JPY'),estimate_revision_number:Number(estimate.revision_number)||null,issued_at:issuance.issued_at||null,order_scope:{performance_time:event.event_time?String(event.event_time):'',venue:String(event.venue||''),services:serviceScope},request_summary:serviceScope,terms_version:String(terms.terms_version||''),payment_due_date:terms.payment_due_date||null,payment_summary:String(terms.payment_summary||''),payment_terms:String(terms.payment_terms),cancellation_terms:String(terms.cancellation_terms),cancellation_bands:Array.isArray(terms.cancellation_bands)?terms.cancellation_bands:[],business_terms:String(terms.business_terms||''),other_terms_sections:Array.isArray(terms.other_terms_sections)?terms.other_terms_sections:[],terms_text:String(terms.terms_text||''),quote,related_documents:related
 };
};
const publicSnapshot=s=>normalizeSnapshot(s);
const receiptFilename=s=>`${s.terms?.confirmation_title||"正式受注確認書"}_${String(normalizeSnapshot(s).case.event_name).replace(/[\\/:*?"<>|\u0000-\u001f]/gu,'').replace(/\s+/gu,'').slice(0,80)||'ARA-TECH'}.pdf`;
function createService({fetchImpl=fetch,createReceipt=pdf.createReceipt,mergeReceipt}={}) {
 if(mergeReceipt)createReceipt=mergeReceipt;
 const db=async(path,options={})=>{
  const {url,serviceRoleKey}=mail.supabaseConfig();
  const r=await fetchImpl(url+'/rest/v1/'+path,{...options,headers:{apikey:serviceRoleKey,authorization:`Bearer ${serviceRoleKey}`,'content-type':'application/json',prefer:'return=representation',...(options.headers||{})}});
  if(!r.ok){let data;try{data=await r.json();}catch{}throw Error(SAFE.has(data?.message)?data.message:'service_unavailable');}
  return r.status===204?null:r.json();
 };
 const rpc=(name,input)=>db('rpc/'+name,{method:'POST',body:JSON.stringify(input)});
 const one=async(table,params)=>{const rows=await db(table+'?'+new URLSearchParams({...params,limit:'1'}));return rows?.[0]||null;};
 async function inquiry(id){return mail.getInquiry(uuid(id),fetchImpl);}
 async function relatedSource(caseId,messageId,attachmentId){
  await inquiry(caseId);
  const row=await one('pa_gmail_message_index',{inquiry_id:`eq.${caseId}`,gmail_message_id:`eq.${text(messageId,200)}`,select:'*'}).catch(()=>{throw Error('related_index_unavailable');});
  if(!row||!['inbound','outbound'].includes(row.direction))throw Error('related_document_invalid');
  const link=await one('pa_gmail_thread_links',{inquiry_id:`eq.${caseId}`,gmail_thread_id:`eq.${row.gmail_thread_id}`,select:'gmail_thread_id'}).catch(()=>{throw Error('related_link_unavailable');});
  if(!link)throw Error('related_document_invalid');
  const a=await gmail.getAttachmentBinary({inquiryId:caseId,gmailMessageId:messageId,gmailAttachmentId:attachmentId},fetchImpl).catch(e=>{throw Error(['gmail_attachment_not_indexed','gmail_attachment_not_found','gmail_read_404'].includes(e.message)?'related_gmail_not_found':'related_gmail_unavailable');});
  if(a.mime_type!=='application/pdf'||!a.filename.toLowerCase().endsWith('.pdf'))throw Error('invalid_pdf');
  await pdf.validatePdf(a.bytes).catch(e=>{throw Error(['invalid_pdf','unsafe_pdf'].includes(e.message)?e.message:'related_pdf_unavailable');});
  return {bytes:a.bytes,identity:{role:'related',file_id:`gmail:${messageId}:${attachmentId}`,gmail_message_id:messageId,gmail_attachment_id:attachmentId,filename:a.filename,mime_type:'application/pdf',sha256:pdf.sha(a.bytes),size:a.bytes.length}};
 }
 async function quoteSource(caseId,messageId,attachmentId){
  const i=await inquiry(caseId);
  const row=await one('pa_gmail_message_index',{inquiry_id:`eq.${caseId}`,gmail_message_id:`eq.${text(messageId,200)}`,select:'*'});
  if(!row||row.direction!=='outbound'||!row.to_addresses.some(v=>address(v)===address(i.email)))throw Error('quote_case_mismatch');
  const link=await one('pa_gmail_thread_links',{inquiry_id:`eq.${caseId}`,gmail_thread_id:`eq.${row.gmail_thread_id}`,conversation_role:'eq.primary_conversation',select:'id'});
  if(!link)throw Error('quote_case_mismatch');
  const attachment=await gmail.getAttachmentBinary({inquiryId:caseId,gmailMessageId:messageId,gmailAttachmentId:attachmentId},fetchImpl);
  if(attachment.mime_type!=='application/pdf'||!attachment.filename.toLowerCase().endsWith('.pdf'))throw Error('invalid_pdf');
  await pdf.validatePdf(attachment.bytes);
  return {inquiry:i,bytes:attachment.bytes,identity:{file_id:`gmail:${messageId}:${attachmentId}`,gmail_message_id:messageId,gmail_attachment_id:attachmentId,filename:attachment.filename,sha256:pdf.sha(attachment.bytes),size:attachment.bytes.length}};
 }
 async function offers(caseId){
  await inquiry(caseId);
  const rows=await db('pa_contract_offers?'+new URLSearchParams({inquiry_id:`eq.${caseId}`,select:'id,version,issued_at,expires_at,snapshot',order:'version.desc',limit:'50'}));
  const contracts=await db('pa_contracts?'+new URLSearchParams({inquiry_id:`eq.${caseId}`,select:'id,version,confirmed_at,snapshot',order:'version.desc',limit:'50'}));
  const history=[];
  for(const o of rows){
   const token=await one('pa_contract_tokens',{offer_id:`eq.${o.id}`,select:'state'});
   const c=contracts.find(v=>v.id===o.id);
   const receipt=c?await one('pa_contract_receipts',{contract_id:`eq.${o.id}`,select:'sha256,created_at'}):null;
   const delivery=c?await one('pa_contract_deliveries',{contract_id:`eq.${o.id}`,select:'id,status,created_at,finished_at,error_code,gmail_message_id',order:'created_at.desc,id.desc'}):null;
   history.push({...o,snapshot:publicSnapshot(o.snapshot),state:c?'accepted':token?.state==='active'&&Date.now()>=Date.parse(o.expires_at)?'expired':token?.state,confirmed_at:c?.confirmed_at,receipt,delivery});
  }
  const messages=await db('pa_gmail_message_index?'+new URLSearchParams({inquiry_id:`eq.${caseId}`,direction:'eq.outbound',select:'gmail_message_id,subject,sent_at,attachment_metadata',order:'sent_at.desc',limit:'100'}));
  const all=await db('pa_gmail_message_index?'+new URLSearchParams({inquiry_id:`eq.${caseId}`,select:'gmail_message_id,gmail_thread_id,direction,sent_at,attachment_metadata',order:'sent_at.desc',limit:'100'}));
  const links=await db('pa_gmail_thread_links?'+new URLSearchParams({inquiry_id:`eq.${caseId}`,select:'gmail_thread_id',limit:'100'}));
  const candidates=all.filter(m=>links.some(l=>l.gmail_thread_id===m.gmail_thread_id)&&['inbound','outbound'].includes(m.direction)).flatMap(m=>(m.attachment_metadata||[]).filter(a=>a.mime_type==='application/pdf'||String(a.filename).toLowerCase().endsWith('.pdf')).map(a=>({gmail_message_id:m.gmail_message_id,gmail_attachment_id:a.id,filename:a.filename,sent_at:m.sent_at,direction:m.direction})));
  return {history,related_candidates:candidates,quotes:messages.flatMap(m=>(m.attachment_metadata||[]).filter(a=>a.mime_type==='application/pdf'||String(a.filename).toLowerCase().endsWith('.pdf')).map(a=>({gmail_message_id:m.gmail_message_id,gmail_attachment_id:a.id,filename:a.filename,sent_at:m.sent_at,subject:m.subject})))};
 }
 async function previewConditions(input){
  const i=await inquiry(input.case_id),custom=String(input.custom_payment||'').trim();
  if(custom&&(input.payment_approved!==true||custom.length>2000))throw Error('invalid_contract');
  const scope=orderScope(input),agreement=issuanceTerms(i.event_date,custom,String(input.approved_payment_date||''));
  return {...agreement,order_scope:scope,preview_text:`ご依頼内容\nイベント：${i.event_name}\n開催日：${i.event_date}\n顧客：${text(input.customer_name,400)}\n税込契約金額：${text(input.amount,12)}円\n${scopeSummary(scope)}\n\n${agreement.terms_text}`};
 }
 async function issue(input,actor){
  requireContractOperations();
  const src=await quoteSource(input.case_id,input.gmail_message_id,input.gmail_attachment_id);
  if(src.identity.sha256!==input.quote_sha256)throw Error('quote_identity_mismatch');
  const amount=Number(input.amount);if(!Number.isSafeInteger(amount)||amount<=0||amount>999999999)throw Error('invalid_contract');
  const i=src.inquiry,scope=orderScope(input);
  const custom=String(input.custom_payment||'').trim();
  if(custom&&(input.payment_approved!==true||custom.length>2000))throw Error('invalid_contract');
  const agreement=issuanceTerms(i.event_date,custom,String(input.approved_payment_date||''));
  const selected=input.related_documents||[];
  if(!Array.isArray(selected)||selected.length>5)throw Error('related_document_invalid');
  const related=[],seen=new Set([src.identity.file_id]);let relatedSize=0;
  for(const item of selected){
   if(!item||typeof item!=='object')throw Error('related_document_invalid');
   const r=await relatedSource(input.case_id,item.gmail_message_id,item.gmail_attachment_id);
   if(seen.has(r.identity.file_id)||r.identity.sha256!==item.sha256)throw Error('related_document_invalid');
   seen.add(r.identity.file_id);relatedSize+=r.bytes.length;
   if(relatedSize>1500000)throw Error('related_documents_too_large');
   related.push({...r.identity,content_base64:r.bytes.toString('base64')});
  }
  const snapshot={event_name:text(i.event_name,200),event_date:i.event_date,recipient:i.email,customer_name:text(input.customer_name,400),confirmer_name:text(i.contact_name||i.customer_name,120),amount,order_scope:scope,request_summary:scopeSummary(scope),...agreement,quote:src.identity,related_documents:related,payment_approval:custom?{actor_id:actor.id,approved_at:new Date().toISOString(),due_date:agreement.payment_due_date}:null};
  const token=crypto.randomBytes(32).toString('hex');
  const result=await rpc('pa_contract_issue',{p_actor:actor.id,p_id:crypto.randomUUID(),p_case:i.id,p_token_hash:pdf.sha(token),p_snapshot:snapshot,p_quote:src.bytes.toString('base64')});
  return {...result,url:`https://ara-tech.cc/pa-contract.html#${token}`};
 }
 async function resolve(token){
  if(typeof token!=='string'||!TOKEN.test(token))throw Error('invalid_link');
   const t=await one('pa_contract_tokens',{token_hash:`eq.${pdf.sha(token)}`,select:'offer_id,state'});
   if(!t)throw Error('invalid_link');
   const o=await one('pa_contract_offers',{id:`eq.${t.offer_id}`,select:'*'});
   if(!o)throw Error('invalid_link');
   if(t.state==='revoked')throw Error(o.snapshot?.snapshot_schema_version===FORMAL_SNAPSHOT_VERSION?'revoked_link':'invalid_link');
   if(t.state==='accepted'){
    const contract=await one('pa_contracts',{id:`eq.${o.id}`,inquiry_id:`eq.${o.inquiry_id}`,select:'snapshot,confirmed_at'});
    if(!contract)throw Error('invalid_link');
    return {state:'accepted',offer:o,contract};
   }
  if(Date.now()>=Date.parse(o.expires_at))throw Error('expired_link');
  const i=await inquiry(o.inquiry_id);
  if(['closed','cancelled','declined','schedule_unavailable'].includes(i.status))throw Error('case_unavailable');
  return {state:'active',offer:o};
 }
 async function view(token){
   requireContractDisplay();
   const {state,offer:o,contract}=await resolve(token);
   if(state==='accepted')return {state,snapshot:publicSnapshot(contract.snapshot),confirmed_at:contract.confirmed_at};
   return {state,snapshot:publicSnapshot(o.snapshot),offer_id:o.id,snapshot_sha256:o.snapshot_sha256,expires_at:o.expires_at};
 }
 async function customerQuote(token){
   requireContractDisplay();
   const r=await resolve(token);
   const bytes=fromBytea(r.offer.quote_pdf);await pdf.validatePdf(bytes,r.offer.quote_sha256);
   return {bytes,filename:normalizeSnapshot(r.state==='accepted'?r.contract.snapshot:r.offer.snapshot).quote.filename,mime_type:'application/pdf'};
 }
 async function customerRelated(token,index){
   requireContractDisplay();
   const r=await resolve(token);
  if(r.state!=='active')throw Error('invalid_link');
  if(!Number.isInteger(index)||index<0)throw Error('related_document_invalid');
  const d=r.offer.snapshot.related_documents?.[index];if(!d||d.role!=='related')throw Error('related_document_invalid');
  const bytes=Buffer.from(d.content_base64,'base64');await pdf.validatePdf(bytes,d.sha256);
  return {bytes,filename:d.filename,mime_type:'application/pdf'};
 }
 async function contract(caseId,id){
  uuid(caseId);uuid(id);await inquiry(caseId);
  const c=await one('pa_contracts',{id:`eq.${id}`,inquiry_id:`eq.${caseId}`,select:'*'});
  if(!c)throw Error('invalid_contract');return c;
 }
 async function ensureReceipt(caseId,id){
  const c=await contract(caseId,id);
  let r=await one('pa_contract_receipts',{contract_id:`eq.${id}`,select:'*'});
  if(!r){
    const o=await one('pa_contract_offers',{id:`eq.${id}`,inquiry_id:`eq.${caseId}`,select:'quote_pdf,quote_sha256'});
    if(!o)throw Error('quote_missing');
    const quote=fromBytea(o.quote_pdf);await pdf.validatePdf(quote,normalizeSnapshot(c.snapshot).quote.sha256);
    const merged=await createReceipt(c.snapshot,quote);
   try{await db('pa_contract_receipts',{method:'POST',body:JSON.stringify({contract_id:id,pdf:'\\x'+merged.bytes.toString('hex'),sha256:merged.sha256,cover_pages:merged.cover_pages,quote_pages:merged.quote_pages})});}catch(error){
    r=await one('pa_contract_receipts',{contract_id:`eq.${id}`,select:'*'});if(!r)throw error;
   }
   r=r||await one('pa_contract_receipts',{contract_id:`eq.${id}`,select:'*'});
  }
  const bytes=fromBytea(r.pdf);if(pdf.sha(bytes)!==r.sha256)throw Error('receipt_identity_mismatch');
  return {bytes,filename:receiptFilename(c.snapshot),mime_type:'application/pdf',sha256:r.sha256,snapshot:c.snapshot};
 }
 async function customerReceipt(token){
   requireContractDisplay();
  const r=await resolve(token);if(r.state!=='accepted')throw Error('receipt_unavailable');
  return ensureReceipt(r.offer.inquiry_id,r.offer.id);
 }
 async function receiptAttachments(caseId,id){
  const receipt=await ensureReceipt(caseId,id);
  return [{filename:receipt.filename,mime_type:'application/pdf',data:receipt.bytes.toString('base64url')}];
 }
 async function accept(input){
  requireContractOperations();
  const r=await resolve(input.token);
  if(r.state==='accepted')return {state:'accepted',already_received:true};
  if(r.offer.id!==input.offer_id)throw Error('invalid_link');
  const quote=fromBytea(r.offer.quote_pdf);await pdf.validatePdf(quote,r.offer.quote_sha256);
  const result=await rpc('pa_contract_accept',{p_token_hash:pdf.sha(input.token),p_offer_id:uuid(input.offer_id),p_snapshot_sha256:input.snapshot_sha256,p_name:input.confirmer_name,p_agree:input.agree===true});
  let receipt_status='pending',email_status=result.outbox_id?'queued':'not_applicable';
  try{await ensureReceipt(r.offer.inquiry_id,r.offer.id);receipt_status='ready';}catch{}
  if(result.outbox_id&&result.actor_id){
   try{
    const commercial=require('./_pa-commercial.cjs').createService({fetchImpl});
    const sent=await commercial.dispatch({job_id:result.outbox_id},{id:result.actor_id});
    email_status=sent.state;
   }catch{
    try{
     const delivery=await one('pa_commercial_outbox',{id:`eq.${result.outbox_id}`,select:'state'});
     email_status=['queued','processing','sent','failed','unknown','cancelled'].includes(delivery?.state)?delivery.state:'unknown';
    }catch{email_status='unknown';}
   }
  }
  return {...result,receipt_status,email_status};
 }
 async function mailData(caseId,id,actor){
  const receipt=await ensureReceipt(caseId,id);
  const body=receiptBody(receipt.snapshot);
  const attachments=await receiptAttachments(caseId,id);
  const preview=await gmail.replyPreview({inquiryId:caseId,actorId:actor.id,body,attachments},fetchImpl);
  if(address(preview.recipient)!==address(receipt.snapshot.recipient))throw Error('recipient_changed');
  return {body,attachments,preview};
 }
 async function send(input,actor){
  requireContractOperations();
  const data=await mailData(input.case_id,input.contract_id,actor);
  await rpc('pa_contract_delivery_claim',{p_actor:actor.id,p_case:input.case_id,p_contract:input.contract_id,p_attempt:uuid(input.attempt_id),p_ack:input.acknowledge_resend===true});
  let sent,dispatched=false,rejected=false;
  const trackedFetch=async(url,options)=>{
   if(url==='https://gmail.googleapis.com/gmail/v1/users/me/messages/send'&&options?.method==='POST'){
    dispatched=true;
    const response=await fetchImpl(url,options);
    rejected=!response.ok&&response.status>=400&&response.status<500;
    return response;
   }
   return fetchImpl(url,options);
  };
  try{
   sent=await gmail.sendReply({inquiryId:input.case_id,actorId:actor.id,body:data.body,attachments:data.attachments,confirmationToken:input.confirmation_token},trackedFetch);
  }catch(e){
   const failed=!dispatched||rejected;
   const status=failed?'failed':'uncertain';
   await db('pa_contract_deliveries?'+new URLSearchParams({id:`eq.${input.attempt_id}`,status:'eq.sending'}),{method:'PATCH',body:JSON.stringify({status,finished_at:new Date().toISOString(),error_code:failed?'mail_failed':'mail_outcome_unknown'})});
   return {state:'accepted',delivery_status:status};
  }
  await db('pa_contract_deliveries?'+new URLSearchParams({id:`eq.${input.attempt_id}`,status:'eq.sending'}),{method:'PATCH',body:JSON.stringify({status:'sent',finished_at:new Date().toISOString(),gmail_message_id:sent.gmail_message_id})});
  return {state:'accepted',delivery_status:'sent'};
 }
 return {offers,quoteSource,relatedSource,previewConditions,issue,view,customerQuote,customerRelated,customerReceipt,accept,ensureReceipt,receiptAttachments,mailPreview:async(input,actor)=>(await mailData(input.case_id,input.contract_id,actor)).preview,send,markUncertain:(input,actor)=>rpc('pa_contract_delivery_uncertain',{p_actor:actor.id,p_case:uuid(input.case_id),p_contract:uuid(input.contract_id)})};
}
module.exports={createService,SAFE,normalizeSnapshot,FORMAL_SNAPSHOT_VERSION};
