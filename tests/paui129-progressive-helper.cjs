const fs=require('fs'),path=require('path'),http=require('http');
const {chromium}=require('playwright');
const {syncRecontactCases}=require('../api/_pa-gmail.cjs');
async function benchmarkDesk(f,a,b){
 const active='44444444-4444-4444-8444-444444444444';
 await f.db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status,event_name,event_date) values($1,'FIXTURE-PERF','Fixture','fixture@example.invalid','AV_INSTALL','new_inquiry','Fixture active','2026-12-12')",[active]);
 const root=path.resolve(__dirname,'..');
 const fakeSession=`const s={user:{id:'fixture-owner'},access_token:'fixture-only',expires_at:9999999999}; export const workspaceAuth={restore:async()=>s,current:async()=>s,subscribe(){}}; export const readUrl=p=>'/fixture-read?path='+encodeURIComponent(p); export const legacyUrl=()=>'/forbidden'; export const readAppointments=async()=>[]; export async function updateCaseBasics({id,revision,changes}){const r=await fetch('/fixture-save',{method:'POST',body:JSON.stringify({id,revision,changes})});if(!r.ok)throw Error('case_basics_conflict');return r.json();}`;
 let counts={}, syncDurations=[],forceFailure=false;
 const server=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');const json=(x,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(x));};
  try{
   if(u.pathname==='/pa-ui/js/integration.mjs'){res.writeHead(200,{'content-type':'text/javascript'});return res.end(fakeSession);}
   if(u.pathname==='/fixture-save'){
    let bytes=[];for await(const x of req)bytes.push(x);const body=JSON.parse(Buffer.concat(bytes));
    const rows=(await f.db.query('update pa_inquiries set customer_name=$1,revision=revision+1 where id=$2 and revision=$3 returning id,revision',[body.changes.customer_name,body.id,body.revision])).rows;
    if(!rows.length)return json({},409);return json(rows[0]);
   }
   if(u.pathname==='/api/pa-gmail'){
    let bytes=[];for await(const x of req)bytes.push(x);const body=JSON.parse(Buffer.concat(bytes)); if(body.action!=='sync_recontact')return json({ok:false},403);
    counts.sync=(counts.sync||0)+1;let t=Date.now();const delayed=async(url,opt)=>{if(String(url).includes('/pa_inquiries?')) await new Promise(r=>setTimeout(r,1500));return f.fetchImpl(url,opt)};
    const result=await syncRecontactCases({caseIds:body.case_ids,actorId:f.actor},delayed);syncDurations.push(Date.now()-t);return json({ok:true,result:forceFailure?{reopened:[],failed:[a]}:result});
   }
   if(u.pathname==='/fixture-read'){
    const route=u.searchParams.get('path');counts[route]=(counts[route]||0)+1;
    if(route==='/data/cases') return json({ok:true,result:{cases:(await f.db.query('select * from pa_inquiries where id=any($1::uuid[])',[[a,b,active]])).rows,progress:[]}});
    return json({ok:true,result:[]});
   }
   if(u.pathname.startsWith('/api/'))return json({ok:false},403);
   const file=path.resolve(root,'.'+decodeURIComponent(u.pathname)); if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile())return json({},404);
   res.writeHead(200,{'content-type':({'.html':'text/html','.mjs':'text/javascript','.js':'text/javascript','.css':'text/css','.json':'application/json'})[path.extname(file)]||'application/octet-stream'});fs.createReadStream(file).pipe(res);
  }catch(e){console.error(e);json({ok:false},500);}
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
 try{
  browser=await chromium.launch({headless:true});const page=await browser.newPage();
  await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  let results=[];
  for(let i=0;i<1;i++){
   counts={};syncDurations=[];let t=Date.now();await page.goto(`http://127.0.0.1:${server.address().port}/pa-admin.html`);await page.locator('#case-list [data-case]').first().waitFor({timeout:30000});const rowMs=Date.now()-t;
   await page.locator('#case-calendar-host').waitFor({state:'visible'});const calMs=Date.now()-t;
   const clickable=await page.locator('#case-list [data-case]').first().isEnabled();
   const notice=await page.locator('#manual-intake-status').innerText();
   if(!notice.includes('確認中'))throw Error('pending notice missing');
   if(syncDurations.length)throw Error('first row waited for synchronization');
   await page.locator('#case-list [data-case]').first().click();
   const selectedBefore=await page.locator('#case-list [data-case].selected').count();
   await page.locator('#refresh-cases:not([disabled])').waitFor({timeout:30000});
   const selectedAfter=await page.locator('#case-list [data-case].selected').count(); if(syncDurations.length!==1)throw Error('sync did not complete after case selection'); if((await page.locator('#manual-intake-status').innerText()).includes('取得できません'))throw Error('sync reported failure');
   if(!selectedBefore||!selectedAfter)throw Error('selected case not preserved');
   await page.locator('#toggle-filters').click();
   await page.locator('#filter').selectOption('all');
   for(const id of [a,b,active])if(await page.locator('#case-list [data-case="'+id+'"]').count()!==1)throw Error('successful sync did not restore every fixture case');
   if(await page.locator('#manual-intake-status').innerText())throw Error('successful sync notice was not cleared');
   results.push({rowMs,calMs,clickable,selectedBefore,selectedAfter,syncDurations:[...syncDurations],casesRequests:counts['/data/cases']||0,attentionRequests:counts['/data/attention']||0,syncRequests:counts.sync||0});
  }
  forceFailure=true;
  await page.reload();
  await page.locator('#refresh-cases:not([disabled])').waitFor({timeout:30000});
  await page.locator('#toggle-filters').click();
  await page.locator('#filter').selectOption('all');
  if(await page.locator('#case-list [data-case="'+a+'"]').count())throw Error('unchecked closed case was presented as current');
  if(!(await page.locator('#manual-intake-status').innerText()).includes('確認できませんでした'))throw Error('failed sync notice missing');
  forceFailure=false;
  await page.goto(`http://127.0.0.1:${server.address().port}/pa-admin.html`);
  await page.locator('#case-list [data-case="'+active+'"]').first().click();
  await page.locator('[data-action="case-basics"]').click();
  await page.locator('dialog[open] [name="customer_name"]').fill('unsaved fixture draft');
  await f.db.query("update pa_inquiries set revision=revision+1,organization_name='Latest fixture' where id=$1",[active]);
  await page.locator('#refresh-cases:not([disabled])').waitFor({timeout:30000});
  if(!(await page.locator('#manual-intake-status').innerText()).includes('別の操作で更新'))throw Error('changed selected case was not flagged');
  if(await page.locator('dialog[open] [name="customer_name"]').inputValue()!=='unsaved fixture draft')throw Error('draft was discarded');
  await page.locator('dialog[open] button[type="submit"]').click();
  if((await f.db.query('select customer_name from pa_inquiries where id=$1',[active])).rows[0].customer_name!=='Fixture')throw Error('conflicting draft was saved');
  await page.locator('dialog[open] [data-case-conflict-view]').click();
  if(!(await page.getByText('保存済みの最新情報').isVisible()))throw Error('latest information unavailable');
  await page.getByRole('button',{name:'最新版を確認して編集を続ける'}).click();
  if(await page.locator('dialog[open] [name="customer_name"]').inputValue()!=='unsaved fixture draft')throw Error('draft was not preserved while rebasing');
  if(await page.locator('dialog[open] [name="organization_name"]').inputValue()!=='Latest fixture')throw Error('unchanged field did not use latest value');
  await page.locator('dialog[open] button[type="submit"]').click();
  await page.locator('dialog.case-basics-dialog').waitFor({state:'detached',timeout:30000});
  const saved=(await f.db.query('select customer_name,organization_name from pa_inquiries where id=$1',[active])).rows[0];
  if(saved.customer_name!=='unsaved fixture draft'||saved.organization_name!=='Latest fixture')throw Error('rebased save lost changes');
  await page.goto(`http://127.0.0.1:${server.address().port}/pa-admin.html`);
  await page.locator('#case-list [data-case="'+active+'"]').first().click();
  await f.db.query("update pa_inquiries set revision=revision+1,organization_name='Fresh selected fixture' where id=$1",[active]);
  await page.locator('#refresh-cases:not([disabled])').waitFor({timeout:30000});
  const selectedText=await page.locator('#case-list [data-case="'+active+'"].selected').first().innerText();
  if(!selectedText.includes('Fresh selected fixture'))throw Error('unedited selection was not refreshed');
  await page.goto(`http://127.0.0.1:${server.address().port}/pa-admin.html`);
  await page.locator('#case-list [data-case="'+active+'"]').first().click();
  await page.locator('[data-tab="schedule"]').click();
  await page.locator('[data-appointment-new]').click();
  await page.locator('#appointment-form [name="title"]').fill('fixture schedule draft');
  await page.locator('#appointment-form [name="appointment_date"]').fill('2026-12-13');
  await f.db.query('update pa_inquiries set revision=revision+1 where id=$1',[active]);
  await page.locator('#refresh-cases:not([disabled])').waitFor({timeout:30000});
  if(await page.locator('#appointment-form [name="title"]').inputValue()!=='fixture schedule draft')throw Error('appointment draft was discarded');
  await page.locator('#appointment-form button[type="submit"]').click();
  if((await page.locator('#appointment-status').innerText()).includes('保存結果'))throw Error('conflicting appointment save was dispatched');
  await page.locator('#manual-intake-status [data-case-conflict-view]').click();
  await page.getByRole('button',{name:'最新版を確認して編集を続ける'}).click();
  if(await page.locator('#appointment-form [name="title"]').inputValue()!=='fixture schedule draft')throw Error('appointment draft was lost when resuming');
  console.log('PAUI129_STARTUP_BENCH '+JSON.stringify(results));
 }finally{await browser?.close();await new Promise(r=>server.close(r));await f.db.query('delete from pa_inquiries where id=$1',[active]);}
}
module.exports={benchmarkDesk};

