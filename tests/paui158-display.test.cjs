'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
const active='11111111-1111-4111-8111-111111111111',closed='22222222-2222-4222-8222-222222222222';
const appointments=[['past','2026-12-13','過去の関連予定'],['today','2026-12-14','今日の関連予定'],['future','2026-12-15','未来の関連予定']].map(([id,appointment_date,title])=>({id,inquiry_id:active,appointment_date,title}));
const integration=`const s={user:{id:'fixture'},access_token:'fixture',expires_at:9999999999}; export const workspaceAuth={restore:async()=>s,current:async()=>s,subscribe(){}}; export const readUrl=p=>'/fixture?path='+encodeURIComponent(p); export const readAppointments=async()=>${JSON.stringify(appointments)}; export const legacyUrl=()=>'/forbidden';`;
(async()=>{
 let releaseSummary,summaryRequested;const requested=new Promise(r=>summaryRequested=r),gate=new Promise(r=>releaseSummary=r);
 const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');
  if(u.pathname==='/pa-ui/js/integration.mjs'){res.writeHead(200,{'content-type':'text/javascript'});return res.end(integration);}
  if(u.pathname==='/fixture'){
   const p=u.searchParams.get('path');let result=[];
   if(p==='/data/cases')result={cases:[{id:active,event_name:'進行中の架空案件',event_date:'2026-12-20',status:'new_inquiry',case_type:'PA_EVENT'},{id:closed,event_name:'終了済み架空案件',event_date:'2026-12-01',status:'closed',case_type:'PA_EVENT'}],progress:[]};
   if(p==='/data/attention')result=[{inquiry_id:active,attention_state:'new_customer_reply'}];
   if(p==='/data/desk-commercial-summary'){summaryRequested();await gate;result=[{inquiry_id:active},{inquiry_id:closed,payment_status:'paid'}];}
   if(p.startsWith('/data/materials/'))result={cards:[],photos:[]};
   res.writeHead(200,{'content-type':'application/json'});return res.end(JSON.stringify({ok:true,result}));
  }
  if(u.pathname.startsWith('/api/'))return res.writeHead(403).end();
  const file=path.resolve(root,'.'+decodeURIComponent(u.pathname));if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return res.writeHead(404).end();
  res.writeHead(200,{'content-type':({'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.css':'text/css'})[path.extname(file)]||'application/octet-stream'});fs.createReadStream(file).pipe(res);
 });
 let browser;try{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch();const context=await browser.newContext({timezoneId:'UTC'});await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.clock.install({time:new Date('2026-12-13T15:01:00Z')});
  await page.goto(origin+'/pa-admin.html?mail-view=readonly',{waitUntil:'domcontentloaded'});await Promise.race([requested,new Promise((_,reject)=>setTimeout(()=>reject(Error('summary request not reached')),10000))]);
  await page.locator('#case-list .load-state').waitFor();assert.equal(await page.locator('#case-list [data-case]').count(),0);
  assert.equal(await page.locator('#case-calendar-host [aria-label="案件カレンダー"]').count(),0);
  assert.equal(await page.locator('#case-summary').innerText(),'読み込み中');
  assert.equal(await page.locator('#global-unread').innerText(),'—');
  await page.locator('#toggle-filters').click();await page.locator('#filter').selectOption('all');await page.locator('#filter').selectOption('active');
  assert.equal(await page.locator('#case-list [data-case]').count(),0);
  releaseSummary();await page.locator('#case-list [data-case="'+active+'"]').first().waitFor();
  let list=await page.locator('#case-list').innerText();assert(!list.includes('終了済み架空案件'));assert(!list.includes('過去の関連予定'));assert(list.includes('今日の関連予定'));assert(list.includes('未来の関連予定'));
  assert((await page.locator('#case-summary').innerText()).includes('1件'));
  await page.locator('#toggle-filters').click();await page.locator('#case-list [data-case="'+active+'"]').first().click();await page.locator('[data-tab="schedule"]').click();assert((await page.locator('body').innerText()).includes('過去の関連予定'));
  await page.locator('#toggle-filters').click();await page.locator('#filter').selectOption('all');list=await page.locator('#case-list').innerText();assert(list.includes('過去の関連予定'));assert(list.includes('終了済み架空案件'));
  await page.locator('#filter').selectOption('active');await page.clock.fastForward('23:59:01');list=await page.locator('#case-list').innerText();assert(!list.includes('今日の関連予定'));assert(list.includes('未来の関連予定'));
  assert.deepEqual(errors,[]);console.log('PASS PAUI-158 loading consistency, JST boundary, unread count, active schedule, history and deliberate past access');
 }finally{releaseSummary?.();await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
