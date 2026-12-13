'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
async function main(){
 const id='11111111-1111-4111-8111-111111111111';let pending=true,unverified=false,revision=1,attention='new_customer_reply';const errors=[];
 const server=http.createServer((req,res)=>{const file=path.resolve(root,'.'+new URL(req.url,'http://localhost').pathname);if(!file.startsWith(root+path.sep))return res.writeHead(403).end();try{res.setHeader('content-type',file.endsWith('.mjs')?'text/javascript':file.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(file));}catch{return res.writeHead(404).end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
 try{
  browser=await chromium.launch({headless:true,...(process.env.PAUI021_BROWSER?{executablePath:process.env.PAUI021_BROWSER}:{})});
  const page=await browser.newPage({viewport:{width:Number(process.env.PAUI139_WIDTH||1440),height:900}});page.on('pageerror',e=>errors.push(e.message));
  const integration=`export const workspaceAuth={async restore(){return {user:{id:'owner'},access_token:'fixture',expires_at:9999999999}},async current(){return this.restore()},subscribe(){}};export const readUrl=p=>'/api/pa-workspace-read?path='+encodeURIComponent(p);export const legacyUrl=()=>'/unused';`;
  await page.route('**/pa-ui/js/integration.mjs',r=>r.fulfill({contentType:'text/javascript',body:integration}));
  await page.route('**/api/pa-workspace-read?**',async r=>{
   const p=new URL(r.request().url()).searchParams.get('path');let value=[];
   const item={inquiry_id:id,pending,unverified,reply_source_id:pending&&!unverified?'reply_one':null,dispatch_locked:false,revision};
   if(p==='/data/cases')value={cases:[{id,event_name:'合成完了案件',status:'closed',case_type:'PA_EVENT',event_date:'2026-12-01'}],progress:[{inquiry_id:id,closed_at:'2026-12-01T00:00:00Z'}]};
   else if(p==='/data/desk-commercial-summary')value=[{inquiry_id:id,payment_status:'confirmed'}];
   else if(p==='/data/desk-commercial-case/'+id)value={state:{inquiry_id:id},summary:{inquiry_id:id,payment_status:'confirmed'}};
   else if(p==='/data/attention'||p==='/data/case/'+id+'/attention')value=[{inquiry_id:id,attention_state:attention,last_seen_inbound_at:'2026-12-02T00:00:00Z'}];
   else if(p==='/data/closed-followups'||p==='/data/case/'+id+'/closed-followup')value=[item];
   else if(p==='/data/mail/'+id)value=[{inquiry_id:id,gmail_message_id:'reply_one',gmail_thread_id:'thread_a',direction:'inbound',message_source:'gmail_received',from_address:'customer@example.invalid',subject:'合成返信',received_at:'2026-12-02T00:00:00Z',attachment_metadata:[]}];
   else if(p==='/data/case/'+id+'/mail-sync')value={inquiry_id:id,scope:'existing_linked_threads',thread_ids:[],complete:false,last_success_at:null,message_count:0};
   else if(p.startsWith('/data/commercial/'))value={estimates:[],offers:[],documents:[],billings:[]};
   else if(p.startsWith('/data/materials/'))value={cards:[],photos:[]};
   await r.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,result:value})});
  });
  await page.route('**/api/pa-gmail',async r=>{const input=r.request().postDataJSON();let context;if(input.action==='mark_handled')attention='handled';else if(input.action==='resolve_closed_reply'){assert.equal(input.revision,revision);pending=false;revision++;}else if(input.action==='reply_context')context={inquiry_id:id,gmail_thread_id:'thread_a',reply_source_message_id:'reply_one',reply_source_explicit:true,recipient:'customer@example.invalid',subject:'Re: 合成返信',reply_source_authority_hash:'a'.repeat(64),cc_addresses:[]};else throw Error('unexpected action '+input.action);await r.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,result:{},...(context?{context}:{})})});});
  await page.route('**/api/pa-mail?surface=commercial',r=>r.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,result:[]})}));
  await page.goto('http://127.0.0.1:'+server.address().port+'/pa-admin.html');
  await page.locator('#toggle-filters').click();await page.locator('#filter').selectOption('action');
  const card=page.locator('[data-case="'+id+'"]');await card.waitFor();assert.match(await card.innerText(),/顧客対応・要対応/);
  await card.click();await page.locator('.tabs [data-tab=conversation]').click({timeout:7000}).catch(async e=>{console.error('UI_DIAGNOSTIC',await page.locator('body').innerText());throw e;});
  await page.locator('[data-reply-message="reply_one"]').waitFor();assert.equal(await page.locator('[data-reply-message="reply_one"]').isEnabled(),true);
  await page.getByRole('button',{name:'確認済みにする'}).click();await page.waitForFunction(()=>document.body.innerText.includes('確認済み'));
  assert.equal(pending,true);assert.equal(await page.getByRole('button',{name:'顧客対応を完了・不要にする'}).count(),1);
  await page.locator('[data-reply-message="reply_one"]').click();const draft=page.locator('[data-reply-body]');await draft.waitFor({state:'visible'});await draft.fill('保存前の合成入力');
  await page.getByRole('button',{name:'顧客対応を完了・不要にする'}).click();await page.waitForFunction(()=>!document.querySelector('[data-action="resolve-closed-reply"]'));
  assert.equal(await draft.inputValue(),'保存前の合成入力','resolving action must not replace an open editor');
  assert.equal(pending,false);assert.equal(await card.count(),0);
  pending=true;unverified=true;revision++;await page.locator('#refresh-cases').click();await card.waitFor();assert.match(await card.innerText(),/返信の確認が必要/);
  assert.deepEqual(errors,[]);console.log('PAUI-139 completed case action/read separation browser: PASS');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1});
