'use strict'
const {createHmac}=require('node:crypto')
const {buildRateLimitBucket}=require('./_request-security.cjs')
const url='https://casedesk.ara-tech.cc/api/site-intake'
module.exports=async function forward(request,input,send=fetch){
 const e=process.env
 if(e.VERCEL_ENV!=='production'||!['ara-tech.cc','www.ara-tech.cc'].includes(request.headers.host)||e.ARA_GENERAL_FIXTURE==='true'||!/^[0-9a-f]{64}$/.test(e.CASEDESK_SITE_INTAKE60||''))throw Error('configuration')
 const peer=buildRateLimitBucket({request,policyName:'PUBLIC_INQUIRY'}).split(':').pop()
 const kind=input.form_kind==='general'?'general':'pa'
 let receipt=null
 if(kind==='general'){
  const {normalize,policy}=require('./_ara-intake.cjs')
  normalize(input)
  const p=policy()
  if(p.spam_adapter!=='turnstile'||!['ara-tech.cc','www.ara-tech.cc'].includes(p.captcha_hostname))throw Error('CONFIG_REQUIRED')
  const token=input.captcha_token
  if(typeof token!=='string'||!token.trim()||token.length>2048)throw Error('invalid_input')
  const check=JSON.stringify({kind,input:{form_kind:kind,submission_key:input.submission_key},peer,phase:'preflight',ts:Date.now()})
  const sig=createHmac('sha256',Buffer.from(e.CASEDESK_SITE_INTAKE60,'hex')).update('intake60\n'+check).digest('hex')
  const pre=await send(url,{method:'POST',headers:{'Content-Type':'application/json','X-Desk-Site':sig},body:check,redirect:'error',signal:AbortSignal.timeout(12000),cache:'no-store'})
  if(pre.status===429)return [429,{ok:false,code:'rate_limited'}]
  if(!pre.ok||(await pre.json()).allowed!==true)throw Error('configuration')
  const res=await send('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
   body:new URLSearchParams({secret:e.ARA_TURNSTILE_SECRET,response:token.trim()})})
  const proof=res.ok&&await res.json()
  if(proof?.success!==true||proof.hostname!==p.captcha_hostname||proof.action!=='general-inquiry')throw Error('spam_verification_failed')
  if(p.receipt_enabled)receipt={subject:p.receipt_subject,body:p.receipt_body}
 }
 const {captcha_token,...fields}=input
 const body=JSON.stringify({kind,input:fields,receipt,peer,phase:kind==='general'?'verified':undefined,ts:Date.now()})
 const mac=createHmac('sha256',Buffer.from(e.CASEDESK_SITE_INTAKE60,'hex')).update('intake60\n'+body).digest('hex')
 const r=await send(url,{method:'POST',headers:{'Content-Type':'application/json','X-Desk-Site':mac},body,redirect:'error',signal:AbortSignal.timeout(26000),cache:'no-store'})
 if(r.status===429)return [429,{ok:false,code:'rate_limited'}]
 if(r.status===409)return [409,{ok:false,code:'submission_content_conflict'}]
 if(!r.ok)throw Error('configuration')
 const row=await r.json()
 if(!/^PA-\d{8}-\d{5}$/.test(row.receipt)||!Number.isFinite(Date.parse(row.received_at))||typeof row.duplicate!=='boolean')throw Error('intake_result_unknown')
 const status=row.duplicate?'unchanged':'queued'
 return [200,{ok:true,inquiry_number:row.receipt,received_at:row.received_at,duplicate:row.duplicate,...(kind==='pa'?{customer_receipt_status:status,internal_notification_status:status}:{notification_status:status})}]
}
