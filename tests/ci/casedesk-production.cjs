'use strict'
const fs=require('node:fs'),assert=require('node:assert/strict')
const {createHash,createHmac,randomBytes,randomUUID}=require('node:crypto')
const pins=require('./casedesk-production.json')
const cfg=require('../../vercel.json')
const read=name=>fs.readFileSync(name,'utf8')
const dest=path=>cfg.rewrites.find(r=>r.source===path)?.destination.split('?')[0]
async function verify(){
 assert.equal(Object.keys(pins).length,23)
 for(const [file,sha] of Object.entries(pins)){
  assert(fs.lstatSync(file).isFile())
  assert.equal(createHash('sha256').update(read(file).replaceAll('\r\n','\n')).digest('hex'),sha,file)
 }
 const old=['pa-case-trash','pa-contract','pa-gmail','pa-mail-brand-test','pa-mail','pa-portal','pa-schedule-response']
 for(const [from,to] of Object.entries({'/api/event-portal':'pa-portal','/api/staff-portal':'pa-portal','/api/pa-workspace-read':'pa-gmail'}))assert.equal(dest(from),'/api/'+to)
 for(const api of old)for(const method of ['GET','POST']){
  let code,headers={}
  const r=await require('../../api/'+api+'.js')({method},{setHeader(k,v){headers[k]=v},status(n){code=n;return this},json(x){return x}})
  assert.equal(code,410);assert.match(headers['Cache-Control'],/no-store/);assert.deepEqual(r,{ok:false,code:'case_desk_moved'})
 }
 for(const path of ['/event-portal','/staff-portal','/pa-schedule-confirm.html','/pa-contract.html']){
  assert.match(read((dest(path)||path).slice(1)),/customer-entry60\.js/)
  const surface=['organizer','staff','schedule','contract'][['/event-portal','/staff-portal','/pa-schedule-confirm.html','/pa-contract.html'].indexOf(path)]
  assert(read((dest(path)||path).slice(1)).includes('data-surface="'+surface+'"'))
  for(const valid of [true,false]){
   const code=valid?'a'.repeat(64):'invalid',actions=[],schedule=surface==='schedule'
   const location={pathname:path,search:schedule?'?token='+code:'',hash:schedule?'':'#'+code,replace:x=>actions.push(x)}
   const document={currentScript:{dataset:{surface}},createElement:()=>({setAttribute(){}}),body:{replaceChildren(){}}}
   require('node:vm').runInNewContext(read('js/customer-entry60.js'),{document,location,URLSearchParams,history:{replaceState:(_a,_b,p)=>actions.push(p)}})
   assert.deepEqual(actions,valid?[path,'https://casedesk.ara-tech.cc/access.html#'+surface+'/'+code]:[path])
  }
  const headers=cfg.headers.find(r=>r.source===path)?.headers||[]
  assert(headers.some(h=>h.key.toLowerCase()==='referrer-policy'&&h.value==='no-referrer'))
  assert(headers.some(h=>h.key.toLowerCase()==='cache-control'&&h.value.includes('no-store')))
 }
 for(const page of ['index','works','contact','download','general-inquiry','pa-inquiry','pa-rental','installation','privacy','stage-production','thanks','tour-pa']){
  assert.match(read(page+'.html'),/ara-tech-logo-horizontal-white\.png/)
 }
 assert(fs.statSync('img/ara-tech-logo-horizontal-white.png').size>1000)
 const owner='owner@example.invalid',key=randomBytes(32)
 require('../../api/_pa-mail.cjs').OFFICIAL_EMAIL=owner
 const policy={verified:true,notification_recipient:owner,receipt_enabled:false,spam_adapter:'turnstile',captcha_hostname:'ara-tech.cc',captcha_site_key:'fixture-only'}
 Object.assign(process.env,{VERCEL_ENV:'production',RATE_LIMIT_HASH_SECRET:randomUUID(),GMAIL_SENDER_ADDRESS:owner,CASEDESK_SITE_INTAKE60:key.toString('hex'),ARA_GENERAL_INQUIRY_ENABLED:'true',ARA_GENERAL_NOTIFICATION_POLICY:JSON.stringify(policy),ARA_TURNSTILE_SECRET:randomUUID()})
 const forward=require('../../api/_case-intake60.cjs')
 const req={headers:{host:'ara-tech.cc','x-forwarded-for':'192.0.2.25'}}
 const mock=async(url,opt)=>{
  if(url==='https://challenges.cloudflare.com/turnstile/v0/siteverify')return Response.json({success:true,hostname:'ara-tech.cc',action:'general-inquiry'})
  assert.equal(url,'https://casedesk.ara-tech.cc/api/site-intake')
  assert.equal(opt.headers['X-Desk-Site'],createHmac('sha256',key).update('intake60\n'+opt.body).digest('hex'))
  assert(!opt.body.includes('captcha_token'))
  return Response.json(JSON.parse(opt.body).phase==='preflight'?{allowed:true}:{receipt:'PA-20990101-00001',received_at:new Date().toISOString(),duplicate:false})
 }
 const general={form_kind:'general',captcha_token:'fixture',submission_key:randomUUID(),customer_name:'架空相談',email:'one@example.invalid',case_type:'OTHER',subject:'一般の相談',body:'相談本文'}
 for(const input of [{submission_key:randomUUID()},general]){
  const [status,body]=await forward(req,input,mock)
  assert.equal((await forward(req,input,async()=>new Response('',{status:429})))[0],429)
  await assert.rejects(forward(req,input,async()=>new Response('',{status:503})))
  assert.equal(status,200);assert.equal(body.duplicate,false)
  await assert.rejects(forward({headers:{host:'example.invalid'}},input,mock))
 }
 console.log('PASS production pins 23, retired APIs 7 + aliases 3, customer routes 4, main pages, signed intake PA/general')
}
verify().catch(e=>{console.error(e.message,e.stack.split('\n')[1]);process.exitCode=1})
