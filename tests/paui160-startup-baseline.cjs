'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=process.env.PAUI160_ROOT||path.resolve(__dirname,'..');
const active='11111111-1111-4111-8111-111111111111',closed='22222222-2222-4222-8222-222222222222',pending='33333333-3333-4333-8333-333333333333';
const cases=[{id:active,event_name:'ACTIVE FIXTURE',event_date:'2027-01-10',status:'new_inquiry',case_type:'PA_EVENT'}, {id:closed,event_name:'CLOSED FIXTURE',event_date:'2026-10-01',status:'closed',case_type:'PA_EVENT'}, {id:pending,event_name:'FOLLOWUP FIXTURE',event_date:'2026-10-02',status:'closed',case_type:'PA_EVENT',recontact_closed_at:'2026-10-03T00:00:00Z'}];
const session=`const s={user:{id:'fixture'},access_token:'fixture',expires_at:9999999999}; export const workspaceAuth={restore:async()=>s,current:async()=>s,subscribe(){}}; export const readUrl=p=>'/fixture?path='+encodeURIComponent(p); export const readAppointments=async()=>[{id:'old',inquiry_id:'${active}',appointment_date:'2026-12-13',title:'PAST'},{id:'today',inquiry_id:'${active}',appointment_date:'2026-12-14',title:'TODAY'},{id:'future',inquiry_id:'${active}',appointment_date:'2026-12-15',title:'FUTURE'}]; export const legacyUrl=()=>'/forbidden';`;
let synced=false;
const server=http.createServer(async(req,res)=>{
 const u=new URL(req.url,'http://127.0.0.1');const send=x=>{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,result:x}));};
 if(u.pathname==='/pa-ui/js/integration.mjs'){res.writeHead(200,{'content-type':'text/javascript'});return res.end(session);}
 if(u.pathname==='/fixture'){
  const p=u.searchParams.get('path');let value=[];
  if(p==='/data/cases')value={cases,progress:[]};
  if(p==='/data/attention')value=[{inquiry_id:active,attention_state:'new_customer_reply'}];
  if(p==='/data/closed-followups')value=[{inquiry_id:pending,pending:true}];
  if(p==='/data/desk-commercial-summary'){await new Promise(r=>setTimeout(r,250));value=cases.map(c=>({inquiry_id:c.id,payment_status:'paid'}));}
  if(p.startsWith('/data/materials/'))value={cards:[],photos:[]};
  return send(value);
 }
 if(u.pathname==='/api/pa-gmail'){let b=[];for await(const x of req)b.push(x);const payload=JSON.parse(Buffer.concat(b));if(payload.action!=='sync_recontact')return res.writeHead(403).end();await new Promise(r=>setTimeout(r,1800));synced=true;return send({reopened:[],failed:[]});}
 if(u.pathname.startsWith('/api/'))return res.writeHead(403).end();
 const file=path.resolve(root,'.'+decodeURIComponent(u.pathname));if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return res.writeHead(404).end();res.writeHead(200,{'content-type':({'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.css':'text/css'})[path.extname(file)]||'application/octet-stream'});fs.createReadStream(file).pipe(res);
});
(async()=>{let browser;try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin='http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch();const context=await browser.newContext({timezoneId:'UTC'});await context.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
 const results=[];
 for(let i=0;i<3;i++){
  synced=false;const page=await context.newPage();await page.clock.setFixedTime(new Date('2026-12-13T15:01:00Z'));
  await page.addInitScript(()=>{window.fixtureTrace=[];new MutationObserver(()=>{const list=document.querySelector('#case-list');if(!list)return;window.fixtureTrace.push({ms:Math.round(performance.now()),ids:[...list.querySelectorAll('[data-case]')].map(e=>e.dataset.case),loading:!!list.querySelector('.load-state'),detail:document.querySelector('#case-ref')?.textContent||''});}).observe(document,{subtree:true,childList:true});});
  const t=Date.now();await page.goto(origin+'/pa-admin.html',{waitUntil:'domcontentloaded'});await page.locator('#case-list [data-case="'+active+'"]').first().waitFor({timeout:30000});const first=Date.now()-t, syncDone=synced;
  await page.locator('#refresh-cases:not([disabled])').waitFor({timeout:30000});const end=Date.now()-t;
  const trace=await page.evaluate(()=>window.fixtureTrace);
  const correct=trace.find(x=>x.ids.includes(active)&&x.ids.includes(pending)&&!x.ids.includes(closed));
  assert.ok(correct,'saved pending follow-up and active case must both be present');
  assert.ok(!trace.some(x=>x.ids.includes(closed)),'closed case without attention must never flash');
  assert.equal(syncDone,false,'the first operable list must not await the delayed sync');
  const listText=await page.locator('#case-list').innerText();
  assert.match(listText,/TODAY/);assert.match(listText,/FUTURE/);assert.doesNotMatch(listText,/PAST/);
  results.push({first_correct_operable_observed_ms:first,sync_complete_at_first:syncDone,sync_end_ms:end,trace});await page.close();
 }
 console.log(JSON.stringify({root,fixture:'identical local mocked inputs; 250ms summary; 1800ms sync',results}));
 }finally{await browser?.close();server.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
