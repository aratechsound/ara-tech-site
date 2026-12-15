import { createMailDraftStore, remainingDraftAttachments } from './mail-drafts.mjs';
import { readSentHistory } from './send-completion.mjs';

const MAIL_ID=/^[A-Za-z0-9_-]{1,200}$/;
const deliveryIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const validMailId=value=>typeof value==='string'&&MAIL_ID.test(value);
const sameAddress=(a,b)=>typeof a==='string'&&a.trim().toLowerCase()===b.trim().toLowerCase();
const keyFor='paui089-send-attempts-v1';
export const parseCc=value=>[...new Set(String(value||'').split(/[;,\n]/).map(v=>v.trim().toLowerCase()).filter(Boolean))];

// Only hashes, case/message/thread IDs, outcomes and timestamps survive a reload. No body,
// recipient, attachment bytes, Auth token or confirmation_token is stored.
export function createAttemptStore(storage, storageKey=keyFor){
  function read(){const rows=JSON.parse(storage.getItem(storageKey)||'[]');if(!Array.isArray(rows)||rows.some(r=>typeof r.key!=='string'||!r.key||typeof r.caseId!=='string'||!r.caseId||!['pending','sent','unknown','cancelled'].includes(r.status)||r.receipt&&(r.receipt.caseId!==r.caseId||!validMailId(r.receipt.messageId)||!validMailId(r.receipt.threadId))))throw Error('send_lock_unavailable');return rows;}
  function write(rows){storage.setItem(storageKey,JSON.stringify(rows));}
  return {
    blocked:id=>read().some(r=>r.caseId===id&&['pending','unknown'].includes(r.status)),
    unresolved:id=>read().find(r=>r.caseId===id&&['pending','unknown'].includes(r.status))?.key,
    has:key=>read().some(r=>r.key===key),
    begin(key,caseId){const rows=read();if(rows.some(r=>r.key===key||r.caseId===caseId&&['pending','unknown'].includes(r.status)))throw Error('send_already_attempted');rows.push({key,caseId,status:'pending',at:new Date().toISOString()});write(rows);},
    cancelled:key=>read().some(r=>r.key===key&&r.status==='cancelled'),
    cancel(key){const rows=read(),row=rows.find(r=>r.key===key);if(!row||!['pending','unknown','cancelled'].includes(row.status))throw Error('send_lock_unavailable');row.status='cancelled';write(rows);},
    release(key){write(read().filter(r=>r.key!==key||r.status!=='pending'));},
    finish(key,status,receipt){const rows=read(),row=rows.find(r=>r.key===key);if(!row)throw Error('send_lock_unavailable');row.status=status;if(receipt){if(receipt.caseId!==row.caseId||!validMailId(receipt.messageId)||!validMailId(receipt.threadId))throw Error('invalid_reply_binding');row.receipt={caseId:row.caseId,messageId:receipt.messageId,threadId:receipt.threadId,...(receipt.repairPending===true&&{repairPending:true})};row.verified=false;}write(rows);},
    receipts:caseId=>read().filter(r=>r.caseId===caseId&&r.status==='sent'&&r.receipt&&!r.verified).map(r=>({key:r.key,...r.receipt})),
    verify(key){const rows=read(),row=rows.find(r=>r.key===key);if(!row||row.status!=='sent')throw Error('send_lock_unavailable');row.verified=true;write(rows);}
  };
}
export function validateAttachmentSizes(files){
  if(files.some(f=>!f.size)||files.reduce((n,f)=>n+f.size,0)>3*1024*1024)throw Error('attachment_limit');
}
export async function encodeAttachments(files){
  validateAttachmentSizes(files);
  return Promise.all(files.map(async file=>{
    const bytes=new Uint8Array(await file.arrayBuffer());let binary='';
    for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));
    return {filename:file.name,mime_type:file.type||'application/octet-stream',size:bytes.length,data:btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')};
  }));
}

export function verifiedSentMail(receipt,value){
  const {caseId,messageId,threadId}=receipt;
  if(!validMailId(messageId)||!validMailId(threadId)||!Array.isArray(value?.links)||!Array.isArray(value.messages)||!value.links.some(l=>l.inquiry_id===caseId&&l.gmail_thread_id===threadId)||value.links.some(l=>l.inquiry_id!==caseId))throw Error('sent_readback_mismatch');
  const unique=new Map();
  for(const row of value.messages){
    if(row.inquiry_id!==caseId||!validMailId(row.gmail_message_id)||!value.links.some(l=>l.gmail_thread_id===row.gmail_thread_id))throw Error('sent_readback_mismatch');
    const old=unique.get(row.gmail_message_id);
    if(old&&(old.gmail_thread_id!==row.gmail_thread_id||old.direction!==row.direction))throw Error('sent_readback_mismatch');
    if(!old)unique.set(row.gmail_message_id,row);
  }
  const sent=unique.get(messageId);
  if(!sent||sent.gmail_thread_id!==threadId||sent.direction!=='outbound'||!Number.isFinite(Date.parse(sent.sent_at||'')))throw Error('sent_readback_mismatch');
  const time=m=>Date.parse(m.received_at||m.sent_at||'')||0;
  return {...value,messages:[...unique.values()].sort((a,b)=>time(b)-time(a)||a.gmail_message_id.localeCompare(b.gmail_message_id))};
}

export function createReplyState({request,attempts,draftFor,readSent=async()=>{throw Error('sent_readback_unavailable');},applySent=()=>{},changed=()=>{},now=Date.now,readOnly=false}){
  const memoryDrafts=createMailDraftStore();
  const caseDraft=draftFor||((id)=>memoryDrafts.forCase('local',id,'reply'));
  const sentJobs=new Map(),sendingCases=new Map();
  let generation=0,revision=0,authGeneration=0,listener=()=>{},activeDraft=null;
  const editor=()=>({body:'',cc:'',attachments:[],missingAttachments:[],persisted:null});
  let state={caseId:null,open:false,phase:'idle',...editor(),context:null,source:null,preview:null,confirmed:false,error:null,history:null,deliveryStatus:'unknown'};
  const notify=()=>{changed(state);listener(state);};
  function invalidate(){revision++;state.preview=null;state.confirmed=false;}
  function stash(){
    if(!activeDraft||sentJobs.has(state.caseId))return;
    const {body,cc,attachments,missingAttachments}=state;
    state.persisted=activeDraft.save({body,cc,attachments,missingAttachments});
  }
  const valid=(g,r,c)=>generation===g&&revision===r&&state.caseId===c&&state.open;
  function sourcePayload(){return {inquiry_id:state.caseId,mode:'normal',reply_source_message_id:state.source.gmail_message_id,reply_source_thread_id:state.source.gmail_thread_id,...(state.deliveryId&&{reply_source_delivery_id:state.deliveryId})};}
  function content(){return {...sourcePayload(),body:state.body.trim(),cc_addresses:parseCc(state.cc),attachments:state.attachments.map(({filename,mime_type,data})=>({filename,mime_type,data}))};}
  function boundContext(c){return c&&c.inquiry_id===state.caseId&&c.gmail_thread_id===state.source.gmail_thread_id&&c.reply_source_message_id===state.source.gmail_message_id&&c.reply_source_explicit===true&&c.reply_source_delivery_id===state.deliveryId&&(!state.formRecipient||sameAddress(c.recipient,state.formRecipient))&&typeof c.recipient==='string'&&c.recipient&&typeof c.subject==='string'&&c.subject&&typeof c.reply_source_authority_hash==='string';}
  function blocked(){try{return attempts.blocked(state.caseId);}catch{return true;}}
  const pending=id=>Boolean(sentJobs.get(id)&&sentJobs.get(id).phase!=='sent');
  function reflect(job){if(state.caseId!==job.receipt.caseId)return;state.phase=job.phase;state.receipt=job.receipt;state.error=null;state.open=false;invalidate();}
  async function refreshSent(caseId){
    const job=sentJobs.get(caseId);if(!job||job.phase==='sent')return;if(job.promise)return job.promise;
    const auth=authGeneration;
    const isCurrent=()=>auth===authGeneration&&sentJobs.get(caseId)===job;
    job.phase='sent-refreshing';reflect(job);
    job.promise=Promise.resolve().then(async()=>{
      try{
        if(job.receipt.repairPending){
          if(readOnly||state.caseId!==caseId)throw Error('sent_readback_unavailable');
          const {result}=await request({action:'reconcile_reply',inquiry_id:caseId,lookup_key:job.key},
            ()=>isCurrent()&&state.caseId===caseId);
          if(!isCurrent())return;
          if(result?.state!=='sent'||result.gmail_message_id!==job.receipt.messageId
            ||result.gmail_thread_id!==job.receipt.threadId||result.readback_pending!==false)throw Error('sent_readback_unavailable');
          job.receipt={...job.receipt,repairPending:false};
        }
        const value=await readSentHistory(async()=>verifiedSentMail(job.receipt,await readSent(job.receipt)),{current:isCurrent});
        if(!isCurrent())return;
        await applySent(caseId,value,job.receipt);
        if(auth!==authGeneration||sentJobs.get(caseId)!==job)return;
        attempts.finish(job.key,'sent',job.receipt);attempts.verify?.(job.key);
        job.phase='sent';
        if(state.caseId===caseId){invalidate();state={...state,open:false,phase:'sent',...editor(),context:null,source:null,preview:null,confirmed:false,history:null,receipt:job.receipt,error:null};}
      }catch{if(auth!==authGeneration||sentJobs.get(caseId)!==job)return;job.phase='sent-unverified';reflect(job);}
      finally{job.promise=null;if(auth===authGeneration)notify();}
    });notify();return job.promise;
  }
  return {
    get:()=>state,
    readOnly,
    subscribe(fn){listener=fn;notify();return()=>{listener=()=>{};};},
    setCase(caseId){
      generation++;invalidate();activeDraft=caseId&&!readOnly?caseDraft(caseId):null;
      try{for(const receipt of attempts.receipts?.(caseId)||[])if(!sentJobs.has(caseId)){
        sentJobs.set(caseId,{key:receipt.key,receipt,phase:'sent-unverified',promise:null});
        activeDraft?.clear();
      }}catch{}
      const job=sentJobs.get(caseId),draft=job?null:activeDraft?.read();
      state={caseId,open:false,phase:job?.phase||(sendingCases.has(caseId)?'sending':'idle'),...editor(),...draft,
        source:null,context:null,preview:null,confirmed:false,error:null,history:null,receipt:job?.receipt||null,deliveryStatus:'unknown'};
      notify();
      if(caseId&&!readOnly&&blocked())void this.refreshSendStatus();
    },
    clearAuth(){generation++;revision++;authGeneration++;memoryDrafts.forgetFiles();activeDraft=null;sentJobs.clear();state={caseId:null,open:false,phase:'idle',...editor(),source:null,context:null,preview:null,confirmed:false,error:null,history:null,receipt:null};notify();},
    pending:id=>pending(id)||sendingCases.has(id),
    resumeSent(){return refreshSent(state.caseId);},
    retrySent(){return refreshSent(state.caseId);},
    close(){if(state.phase==='sending'||state.phase==='sent-refreshing')return;generation++;invalidate();state.open=false;notify();},
    async open(row,{formRecipient,deliveryId}={}){
      if(this.pending(state.caseId))return;
      const outbound=deliveryId!==undefined;
      const allowed=outbound?row.direction==='outbound'&&formRecipient&&deliveryIdPattern.test(deliveryId):!readOnly&&row.direction==='inbound'&&row.index_state!=='not_indexed';
      if(!state.caseId||row.inquiry_id!==state.caseId||!allowed||!validMailId(row.gmail_message_id)||!validMailId(row.gmail_thread_id))throw Error('invalid_reply_source');
      generation++;invalidate();sentJobs.delete(state.caseId);state.receipt=null;state.open=true;state.source={...row};state.formRecipient=formRecipient;state.deliveryId=deliveryId;state.sampleHtml=null;
      state.context=null;state.error=null;state.phase='context-loading';state.history=null;
      const g=generation,c=state.caseId,isCurrent=()=>generation===g&&state.caseId===c&&state.open;notify();
      try{const data=await request({action:'reply_context',...sourcePayload()},isCurrent);if(!isCurrent())return;
        if(!boundContext(data.context)||readOnly&&(data.read_only!==true||!data.sample_html))throw Error('invalid_reply_binding');
        state.context=data.context;state.sampleHtml=readOnly?data.sample_html:null;
        if(state.persisted===null)state.cc=(data.context.cc_addresses||[]).join(', ');
        state.phase='editing';
      }catch(e){if(!isCurrent())return;state.phase='error';state.error=e.message||'context_unavailable';}
      notify();
    },
    edit(field,value){
      if(readOnly||this.pending(state.caseId)||!['body','cc','attachments','missingAttachments'].includes(field))return;
      invalidate();
      if(field==='attachments'){
        const added=value.filter(item=>!state.attachments.includes(item));
        state.missingAttachments=remainingDraftAttachments(state.missingAttachments,added);
      }
      state[field]=value;
      state.error=null;if(state.phase!=='context-loading')state.phase=state.context?'editing':'error';stash();notify();
    },
    returnToEdit(){if(this.pending(state.caseId)||!state.open||!['preview-loading','ready'].includes(state.phase))return;invalidate();state.phase='editing';notify();},
    discardDraft(){
      if(readOnly||this.pending(state.caseId))return;
      invalidate();activeDraft?.clear();Object.assign(state,editor());
      state.cc=(state.context?.cc_addresses||[]).join(', ');
      state.error=null;if(state.phase!=='context-loading')state.phase=state.context?'editing':'error';
      notify();
    },
    attachmentError(){invalidate();state.error='attachment_limit';notify();},
    confirm(value){state.confirmed=!readOnly&&Boolean(value)&&state.phase==='ready';notify();},
    canSend(){return !readOnly&&state.phase==='ready'&&state.confirmed&&state.preview&&Date.parse(state.preview.expires_at)>now()&&!blocked();},
    blocked,
    canCancel(){try{return !readOnly&&state.deliveryStatus==='reserved'&&Boolean(attempts.unresolved(state.caseId));}catch{return false;}},
    async refreshSendStatus(){
      if(readOnly||!state.caseId)return;
      const c=state.caseId,auth=authGeneration;let key;
      try{key=attempts.unresolved(c);}catch{state.deliveryStatus='unknown';notify();return;}
      if(!key)return;
      try{const {result}=await request({action:'prepared_reply_status',inquiry_id:c,operation_id:key},()=>auth===authGeneration&&state.caseId===c);
        if(auth!==authGeneration||state.caseId!==c||attempts.unresolved(c)!==key)return;
        state.deliveryStatus=['reserved','started','cancelled'].includes(result?.state)?result.state:'unknown';
        if(state.deliveryStatus==='cancelled'){attempts.cancel(key);if(sendingCases.get(c)===key)sendingCases.delete(c);invalidate();state.phase='editing';state.error='send_cancelled';stash();}
      }catch{
        try{if(auth===authGeneration&&state.caseId===c&&attempts.unresolved(c)===key)state.deliveryStatus='unknown';}catch{}
      }
      if(auth===authGeneration&&state.caseId===c)notify();
    },
    invalidateAuth(){if(state.preview){invalidate();state.phase='editing';state.error='login_required';notify();}},
    expire(){if(state.preview&&Date.parse(state.preview.expires_at)<=now()){invalidate();state.phase='editing';state.error='preview_expired';notify();}},
    async preview(){
      if(readOnly){
        if(state.context&&state.sampleHtml){
          state.preview={...state.context,html:state.sampleHtml,attachments:[]};
          state.phase='ready';
          notify();
        }
        return;
      }
      if(!state.context||state.missingAttachments.length||blocked()||this.pending(state.caseId)||state.phase==='preview-loading')return;
      invalidate();state.phase='preview-loading';state.error=null;const g=generation,r=revision,c=state.caseId,payload=content(),context=state.context;notify();
      if(!payload.body||payload.body.length>20000){state.phase='editing';state.error='body_required';notify();return;}
      try{const data=await request({action:'reply_preview',operation_protocol:1,...payload},()=>valid(g,r,c));if(!valid(g,r,c))return;const p=data.preview;
        if(!boundContext(p)||p.recipient!==context.recipient||p.subject!==context.subject||p.reply_source_authority_hash!==context.reply_source_authority_hash||p.mode!=='normal'||!p.confirmation_token||!p.html||Date.parse(p.expires_at)<=now()||JSON.stringify(p.cc_addresses)!==JSON.stringify(payload.cc_addresses))throw Error('invalid_reply_binding');
        if(!Array.isArray(p.attachments)||p.attachments.length!==state.attachments.length||p.attachments.some((file,index)=>!file.filename||file.size!==state.attachments[index].size))throw Error('invalid_reply_binding');
        if(!/^[a-f0-9]{64}$/.test(p.operation_id||''))throw Error('reply_protocol_unavailable');
        state.preview={...p,payload,key:p.operation_id};state.phase='ready';state.confirmed=false;
      }catch(e){if(!valid(g,r,c))return;state.preview=null;state.phase='editing';state.error=e.message||'preview_unavailable';}
      notify();
    },
    async send(){
      if(!this.canSend())return;
      const p=state.preview,g=generation,r=revision,c=state.caseId,auth=authGeneration,draft=activeDraft;
      if(attempts.has(p.key)){state.error='send_already_attempted';state.confirmed=false;notify();return;}
      // Lock synchronously before awaiting authentication or starting a POST.
      try{attempts.begin(p.key,c);}catch{state.error='send_lock_unavailable';state.confirmed=false;notify();return;}
      sendingCases.set(c,p.key);state.phase='sending';state.confirmed=false;notify();
      let statusPolls=0;
      const poll=()=>{
        if(auth!==authGeneration||state.caseId!==c||sendingCases.get(c)!==p.key)return;
        statusPolls++;
        void this.refreshSendStatus().finally(()=>{
          if(auth!==authGeneration||state.caseId!==c||sendingCases.get(c)!==p.key||state.deliveryStatus==='started')return;
          if(statusPolls<6)setTimeout(poll,1000);
          else notify();
        });
      };
      setTimeout(poll,250);
      try{const data=await request({action:'send_confirmed_reply',...p.payload,operation_id:p.key,confirmation_token:p.confirmation_token},()=>valid(g,r,c));
        if(!validMailId(data.result?.gmail_message_id)||!validMailId(data.result?.gmail_thread_id)||data.result.gmail_thread_id!==p.gmail_thread_id)throw Error('send_outcome_unknown');
        const receipt={caseId:c,messageId:data.result.gmail_message_id,threadId:data.result.gmail_thread_id,repairPending:data.result.readback_pending===true};
        try{attempts.finish(p.key,'sent',receipt);}catch{}
        draft?.clear();
        if(authGeneration!==auth)return;
        const job={key:p.key,receipt,phase:'sent-refreshing',promise:null};sentJobs.set(c,job);reflect(job);notify();await refreshSent(c);
      }catch(error){
        if(attempts.cancelled?.(p.key))return;
        let beforeDispatch=error.beforeDispatch===true;
        try{if(beforeDispatch)attempts.release(p.key);else attempts.finish(p.key,'unknown');}catch{beforeDispatch=false;}
        if(auth!==authGeneration||state.caseId!==c)return;
        invalidate();
        state.phase=beforeDispatch?'editing':'unknown';
        state.error=beforeDispatch?error.message:'send_outcome_unknown';
        if(!beforeDispatch)void this.refreshSendStatus();
      }
      finally{if(sendingCases.get(c)===p.key)sendingCases.delete(c);}
      notify();
    },
    async cancelSend(){
      if(readOnly||!state.caseId||state.cancelling)return;
      const c=state.caseId,auth=authGeneration;let key;
      try{key=attempts.unresolved(c);}catch{state.error='send_lock_unavailable';notify();return;}
      if(!key)return;
      state.cancelling=true;notify();
      try{
        const {result}=await request({action:'cancel_prepared_reply',inquiry_id:c,operation_id:key},()=>auth===authGeneration&&state.caseId===c);
        if(auth!==authGeneration||state.caseId!==c)return;
        if(result?.state!=='cancelled'){state.error='send_outcome_unknown';return;}
        attempts.cancel(key);if(sendingCases.get(c)===key)sendingCases.delete(c);invalidate();state.phase='editing';state.error='send_cancelled';state.deliveryStatus='cancelled';stash();
      }catch{if(auth===authGeneration&&state.caseId===c){state.error='send_outcome_unknown';void this.refreshSendStatus();}}
      finally{if(auth===authGeneration&&state.caseId===c){state.cancelling=false;notify();}}
    },
    async history(read){
      const c=state.caseId,g=generation,auth=authGeneration;if(!c||state.history?.loading)return;
      const isCurrent=()=>g===generation&&auth===authGeneration&&state.caseId===c&&state.open;
      invalidate();state.history={loading:true};notify();
      if(!readOnly&&!sendingCases.has(c)){
        try{
          const lookupKey=attempts.unresolved(c);
          if(lookupKey){
            const {result}=await request({action:'reconcile_reply',inquiry_id:c,lookup_key:lookupKey},isCurrent);
            if(!isCurrent())return;
            if(result?.state==='sent'&&validMailId(result.gmail_message_id)&&validMailId(result.gmail_thread_id)){
              const receipt={caseId:c,messageId:result.gmail_message_id,threadId:result.gmail_thread_id,repairPending:result.readback_pending===true};
              attempts.finish(lookupKey,'sent',receipt);
              activeDraft?.clear();
              sentJobs.set(c,{key:lookupKey,receipt,phase:'sent-unverified',promise:null});
              state.history=null;
              await refreshSent(c);
              return;
            }
          }
        }catch{}
      }
      if(!isCurrent())return;
      try{const result=await read(c);if(generation!==g||state.caseId!==c)return;state.history=result;}
      catch{if(generation!==g)return;state.history={error:true};}notify();
    }
  };
}
