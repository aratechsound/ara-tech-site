import {workspaceAuth} from './js/integration.mjs'
import {createAttemptStore,encodeAttachments} from './js/reply-state.mjs'
const $=id=>document.getElementById(id)
const host='https://casedesk.ara-tech.cc'
const notice=t=>{$('status').textContent=t}
let sessionId,port,locked=false,timer,attempts
const say=data=>port.postMessage(data)
async function request(input,binary=false){
 const session=await workspaceAuth.restore()
 if(!session||sessionId&&sessionId!==session.user.id)throw Error('identity')
 sessionId=session.user.id
 const r=await fetch('/api/pa-gmail',{method:'POST',redirect:'error',cache:'no-store',
  signal:AbortSignal.timeout(35000),headers:{'Content-Type':'application/json','X-Case-Desk':'verified-operator',Authorization:'Bearer '+session.access_token},body:JSON.stringify(input)})
 if(binary&&r.ok)return r.blob()
 const v=await r.json()
 if(!r.ok||!v.ok||!v.result)throw Object.assign(Error('verification'),{before:v.delivery_attempt==='not_started'})
 return v.result
}
function closeReview(){
 clearTimeout(timer)
 $('send').disabled=true;$('agree').checked=false;$('review').hidden=true
}
async function begin(data){
 const {caseId,view}=data
 const base={inquiry_id:caseId}
 const auth=await workspaceAuth.restore()
 if(!auth?.user?.id)throw Error('identity')
 sessionId=auth.user.id
 attempts=createAttemptStore(localStorage)
 if(view==='history'){
  const r=await request({...base,action:'desk46_history'})
  say({state:'history',messages:r.messages,pending:r.pending||attempts.blocked(caseId)})
  return
 }
 if(view==='file'){
  const list=await request({...base,action:'desk46_history'})
  const item=list.messages.flatMap(m=>m.files46).find(f=>f.id===data.file&&f.message===data.message)
  if(!item)throw Error('identity')
  const file=await request({...base,action:'attachment_download',gmail_message_id:item.message,gmail_attachment_id:item.id},true)
  if(file.size!==item.size||file.type.split(';')[0]!==item.type)throw Error('identity')
  say({state:'file',file})
  return
 }
 if(view!=='review')throw Error('identity')
 const pending=attempts.unresolved(caseId)
 function hold(){
  closeReview()
  notice('配送結果を確認できません。再送せず、同じ記録を照合してください。')
  $('verify').hidden=false
  say({state:'held'})
 }
 const record=(op,result,recovered)=>{
  if(result.state!=='sent'||!result.message||!result.thread)return hold()
  attempts.finish(op,'sent',{caseId,messageId:result.message,threadId:result.thread})
  closeReview();$('verify').hidden=true;notice('送信記録を確認しました。')
  say({state:'sent',message:result.message,recovered})
 }
 $('verify').onclick=async e=>{
  if(!e.isTrusted||$('verify').disabled)return
  $('verify').disabled=true
  try{
   const op=attempts.unresolved(caseId)
   if(!op)throw Error()
   record(op,await request({...base,action:'desk46_status',operation_id:op}),true)
  }catch{hold()}finally{$('verify').disabled=false}
 }
 if(pending)return hold()
 const {to,cc,kind,subject,body,source,thread}=data
 const attachments=await encodeAttachments(data.files)
 const input={...base,to,cc,kind,subject,body,source,thread,attachments}
 const v=await request({...input,action:'desk46_preview'})
 if(v.subject!==subject||v.recipient.toLowerCase()!==to.toLowerCase()||v.attachments.length!==attachments.length||
    !v.attachments.every((f,i)=>f.size===attachments[i].size&&f.filename===attachments[i].filename)||
    !/^[0-9a-f]{64}$/.test(v.operation_id)||!v.confirmation_token||v.expiresAt<=Date.now())throw Error('verification')
 $('address').textContent='宛先　'+v.recipient+(v.cc.length?'\nCc　'+v.cc.join(', '):'')
 $('title').textContent=v.subject;$('text').textContent=v.body
 for(const item of v.attachments){
  const li=document.createElement('li');li.textContent=item.filename+'　'+Math.ceil(item.size/1024)+' KB';$('files').append(li)
 }
 if(!attachments.length)$('files').textContent='添付なし'
 const expire=()=>{closeReview();notice('確認期限を過ぎました。編集に戻り、もう一度内容を確認してください。')}
 timer=setTimeout(expire,Math.max(0,v.expiresAt-Date.now()))
 $('review').hidden=false
 notice('下のボタンを押すと実際に送信されます。')
 $('agree').onchange=e=>{if(e.isTrusted&&!locked)$('send').disabled=!e.target.checked}
 $('send').onclick=async e=>{
  if(!e.isTrusted||locked||$('send').disabled||!$('agree').checked||document.visibilityState!=='visible')return
  if(Date.now()>=v.expiresAt)return expire()
  locked=true;clearTimeout(timer);$('send').disabled=true;$('agree').disabled=true
  say({state:'sending'});notice('送信結果を照合しています。画面を閉じないでください。')
  try{
   await navigator.locks.request('pa-confirmed-mail-'+caseId,async()=>{
    if(!document.hasFocus()||Date.now()>=v.expiresAt||attempts.blocked(caseId))throw Error('locked')
    const op=v.operation_id
    attempts.begin(op,caseId)
    try{
     const result=await request({...input,action:'desk46_confirm',confirm:true,operation_id:op,confirmation_token:v.confirmation_token})
     record(op,result,false)
    }catch(err){
     if(err.before){attempts.release(op);throw err}
     hold()
    }
   })
  }catch{
   if(attempts.blocked(caseId))return hold()
   closeReview();notice('送信を開始できませんでした。編集に戻り、原稿を確認してください。')
   say({state:'refused'})
  }
 }
 say({state:'ready'})
}
addEventListener('message',e=>{
 if(port||window===parent||e.origin!==host||e.source!==parent||e.data?.channel!=='case46'||e.ports.length!==1)return
 port=e.ports[0]
 begin(e.data).catch(err=>{
  closeReview()
  notice(err.message==='identity'?'旧配送の本人認証を確認できません。原稿は編集画面に残っています。':'返信元・宛先・添付または認証を照合できません。編集に戻って確認してください。')
  say({state:'refused'})
 })
})
if(window!==parent)parent.postMessage('case46-ready',host)
