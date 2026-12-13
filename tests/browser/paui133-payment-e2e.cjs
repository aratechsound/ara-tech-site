'use strict';
const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright'),{setup}=require('../validate-pam-025-direct-confirmation.cjs');
const {createService}=require('../../api/_pa-commercial.cjs'),{createHandler}=require('../../api/_pa-commercial-handler.cjs');
const root=path.resolve(__dirname,'../..');
const read=req=>new Promise((resolve,reject)=>{const a=[];req.on('data',x=>a.push(x));req.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(a)));}catch(e){reject(e);}});});
async function waitForAsync(check,label){const deadline=Date.now()+30000;while(Date.now()<deadline){if(await check())return;await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out waiting for '+label);}
async function main(){let f,server,browser,summaryFail=false;
 global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};
 try{
  f=await setup();const estimate=await f.createEstimate();
  await f.db.exec("alter table public.pa_inquiries add column case_type text default 'PA_EVENT'");
  await f.db.exec(fs.readFileSync(path.join(root,'supabase/migrations/20261210191538_paui133_payment_basis.sql'),'utf8'));
  for(const name of ['20261204040858_paui114_preserve_active_confirmation.sql','20261210195309_paui133_invoice_mail.sql','20261210230214_paui134_invoice_payment_dates.sql','20261211090000_paui132_confirmation_attachments.sql','20261211092000_paui132_claim_confirmation.sql'])await f.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8'));
  if(process.env.PAUI133_LEGACY_HISTORY){
   const first=crypto.randomUUID(),second=crypto.randomUUID();
   for(const [id,date,amount,memo] of [[first,'2026-12-01',50000,'旧入金一'],[second,'2026-12-02',process.env.PAUI137_OVERPAY?80000:20000,'旧入金二']])
    await f.db.query('insert into pa_payment_records(id,inquiry_id,payment_date,amount,payment_method,confirmation_memo,confirmed_by,confirmed_by_label) values($1,$2,$3,$4,\'cash\',$5,$6,\'fixture owner\')',[id,f.inquiryId,date,amount,memo,f.actor.id]);
   await f.db.query("insert into pa_payment_adjustments(id,inquiry_id,billing_id,payment_id,delta_minor,reason,operation_id,adjusted_by) values($1,$2,null,$3,-5000,'旧訂正の根拠',$4,$5)",[crypto.randomUUID(),f.inquiryId,first,crypto.randomUUID(),f.actor.id]);
  }
  await f.db.query("insert into pa_case_mail_attention(inquiry_id,attention_state) values($1,'handled')",[f.inquiryId]);
  const est=(await f.db.query('select * from pa_estimate_revisions where id=$1',[estimate.id])).rows[0];
  const document=(await f.db.query('select id,original_filename from pa_commercial_documents where id=$1',[est.document_id])).rows[0];
  const fetchImpl=async(url,options={})=>{const u=new URL(url),table=u.pathname.split('/').at(-1);
   if(u.pathname.includes('/rpc/paui133_')||u.pathname.includes('/rpc/paui134_')){
    const args=JSON.parse(options.body),keys=Object.keys(args);try{const r=await f.db.query(`select public.${table}(${keys.map((k,i)=>`${k} => $${i+1}`).join(',')}) result`,keys.map(k=>typeof args[k]==='object'&&args[k]!==null?JSON.stringify(args[k]):args[k]));return new Response(JSON.stringify(r.rows[0].result),{status:200});}
    catch(error){console.error('fixture rpc:',table,error.message);return new Response(JSON.stringify({message:error.message}),{status:400});}
   }
   if(table==='paui132_confirmation_attachments'){
    const rows=(await f.db.query('select position,filename,mime_type,content,sha256 from paui132_confirmation_attachments where outbox_id=$1 and inquiry_id=$2 order by position',[u.searchParams.get('outbox_id').slice(3),u.searchParams.get('inquiry_id').slice(3)])).rows;
    return new Response(JSON.stringify(rows.map(x=>({...x,content:'\\x'+Buffer.from(x.content).toString('hex')}))),{status:200});
   }
   if(['paui133_payment_basis','paui133_payment_basis_events','paui133_invoice_revisions','paui134_invoice_date_events'].includes(table)){
    const inquiry=u.searchParams.get('inquiry_id').slice(3),cursor=u.searchParams.get('id');
    const rows=(await f.db.query(`select * from public.${table} where inquiry_id=$1${cursor?` and id${cursor.startsWith('eq.')?'=':'>'}$2`:''} order by ${table==='paui133_payment_basis'?'revision':'id'} limit 100`,[inquiry,...(cursor?[cursor.slice(3)]:[])])).rows;
    return new Response(JSON.stringify(rows.map(row=>Object.fromEntries(Object.entries(row).map(([k,v])=>[k,v instanceof Date&&['due_date','customer_planned_payment_on'].includes(k)?v.toISOString().slice(0,10):v])))),{status:200});
   }
   return f.fetchImpl(url,options);
  };
  let deliveries=0,releaseDelivery;const service=createService({fetchImpl,sendTransport:async(job,files,trace)=>{deliveries++;assert.equal(job.job_kind,'invoice');assert.equal(job.recipient,'invoice@example.invalid');assert.deepEqual(Buffer.from(files[0].data,'base64url'),f.quote);if(process.env.PAUI133_INVOICE_DELAYED_CLOSE)await new Promise(resolve=>{releaseDelivery=resolve;});if(process.env.PAUI133_INVOICE_UNKNOWN_UI){trace.provider_response_received=true;trace.provider_http_status=503;throw Error('synthetic provider outcome unknown');}return {gmail_message_id:'fixture_invoice',gmail_thread_id:'fixture_thread'};}});process.env.PA_MAIL_OWNER_USER_ID=f.actor.id;
  const handler=createHandler({service,admin:async token=>({id:token==='owner'?f.actor.id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}),rate:async()=>({allowed:true})});
  server=http.createServer(async(req,res)=>{try{const u=new URL(req.url,'http://localhost');
   if(u.pathname==='/'){
    const snapshot={case_status:'reviewing',can_reopen_paid_case:true,state:{inquiry_id:f.inquiryId,current_estimate_revision_id:est.id},estimates:[est],documents:[document],billings:[]};
    res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return res.end(`<!doctype html><main id="billing"></main><script type="module">
import {renderDeskBillingActions} from '/js/pa-commercial-admin.js';const c={id:${JSON.stringify(f.inquiryId)}},controller=new AbortController();const ctx={case:c,signal:controller.signal,getCurrentCase:()=>c,getAccessToken:async()=> 'owner',readSnapshot:async()=>fetch('/fixture/snapshot').then(r=>r.json())};ctx.refreshCommercial=async()=>renderDeskBillingActions(document.querySelector('#billing'),ctx);await ctx.refreshCommercial();</script>`);
   }
   if(u.pathname==='/fixture/snapshot'){
    const docs=(await f.db.query('select id,original_filename from pa_commercial_documents where inquiry_id=$1',[f.inquiryId])).rows;
    const status=(await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status;
    const commercial=(await f.db.query('select revision,settlement_state from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0];
    const payments=(await f.db.query('select * from pa_payment_records where inquiry_id=$1 order by payment_date',[f.inquiryId])).rows;
    const adjustments=(await f.db.query('select * from pa_payment_adjustments where inquiry_id=$1',[f.inquiryId])).rows;
    const outbox=(await f.db.query('select * from pa_commercial_outbox where inquiry_id=$1',[f.inquiryId])).rows;
    res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({case_status:status,can_reopen_paid_case:true,state:{inquiry_id:f.inquiryId,current_estimate_revision_id:est.id,...commercial},estimates:[est],documents:docs,billings:[],payments,adjustments,outbox}));
   }
   if(u.pathname==='/fixture/case-status')return res.end((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status);
   if(u.pathname==='/fixture/delivery-started')return res.end(releaseDelivery?'yes':'no');
   if(u.pathname==='/fixture/release-delivery'){if(!releaseDelivery){res.writeHead(409);return res.end('not started');}releaseDelivery();return res.end('ok');}
   if(u.pathname==='/fixture/fail-summary'){summaryFail=true;return res.end('ok');}
   if(u.pathname==='/pa-ui/js/integration.mjs'){
    res.writeHead(200,{'content-type':'text/javascript'});return res.end(`export const workspaceAuth={async restore(){return {user:{id:'fixture-owner'},access_token:'fixture',expires_at:9999999999};},async current(){return this.restore();},subscribe(){}};export const readUrl=p=>'/fixture/read?path='+encodeURIComponent(p);export const legacyUrl=()=>'/forbidden';`);
   }
   if(u.pathname==='/fixture/read'){
    const readPath=u.searchParams.get('path');let result=[];
    if(readPath==='/data/cases'){
      const row=(await f.db.query('select status,event_name,event_date from pa_inquiries where id=$1',[f.inquiryId])).rows[0];
      result={cases:[{...row,id:f.inquiryId,case_type:'PA_EVENT'}],progress:[]};
    }else if(readPath==='/data/attention')result=[{inquiry_id:f.inquiryId,attention_state:'handled'}];
    else if(readPath==='/data/desk-commercial-summary'){
      if(summaryFail){res.writeHead(503,{'content-type':'application/json'});return res.end(JSON.stringify({ok:false,code:'service_unavailable'}));}
      const row=(await f.db.query('select status from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];
      result=[{inquiry_id:f.inquiryId,payment_status:row?.status||'unset'}];
    }
    res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({ok:true,result}));
   }
   if(u.pathname==='/api/pa-mail'){const body=await read(req);res.status=n=>{res.statusCode=n;return res;};res.json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));return res;};return handler({...req,headers:req.headers,body},res);}
   const file=path.resolve(root,decodeURIComponent(u.pathname.slice(1)));if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
   const type={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html'}[path.extname(file)]||'application/octet-stream';
   res.writeHead(200,{'content-type':type+'; charset=utf-8'});fs.createReadStream(file).pipe(res);
  }catch(error){console.error('fixture server:',error.message);res.writeHead(500);res.end(error.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;process.env.ALLOWED_ORIGINS=base;
  const denied=await fetch(base+'/api/pa-mail?surface=commercial',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer other'},body:JSON.stringify({action:'select_payment_basis',case_id:f.inquiryId})}).catch(()=>null);
  // global fetch is blocked, so authorization is also checked through the UI browser request below.
  assert.equal(denied,null);
  browser=await chromium.launch({headless:true,...(process.platform==='win32'?{executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'}:{})});const page=await browser.newPage({viewport:{width:390,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('response',async r=>{if(r.url().includes('/api/pa-mail')&&r.status()>=400)console.error('fixture API:',r.status(),await r.text());});await page.goto(base+'/');
  const deniedResponses=await page.evaluate(async(caseId)=>Promise.all(['select_payment_basis','confirm_payment_basis','cancel_payment_confirmation','change_invoice_dates'].map(async action=>{const r=await fetch('/api/pa-mail?surface=commercial',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer other'},body:JSON.stringify({action,case_id:caseId})});return {status:r.status,body:await r.json()};})),f.inquiryId);
  for(const response of deniedResponses){assert.equal(response.status,401);assert.equal(response.body.code,'not_authorized');}
  const billing=page.locator('#billing');await billing.getByRole('button',{name:'見積 第1版を支払い基準にする'}).waitFor({timeout:3000}).catch(async e=>{console.error('fixture UI:',await billing.innerText(),'errors:',errors);throw e;});await billing.getByRole('button',{name:'見積 第1版を支払い基準にする'}).click();let dialog=page.getByRole('dialog',{name:'支払い基準を確認'});
  await dialog.getByLabel('原本と総額を確認し、この書類を支払い確認に使います（必須）').check();await dialog.getByRole('button',{name:'この書類を基準にする'}).click();
  if(process.env.PAUI133_LEGACY_HISTORY){
   await billing.getByText(/要確認/u).first().waitFor();
   await billing.getByText('既存の入金原記録と訂正を確認').click();
   await billing.getByText('旧入金一').waitFor();await billing.getByText('旧入金二').waitFor();await billing.getByText('旧訂正の根拠').waitFor();
   assert.equal(await billing.getByText('入金原記録：',{exact:true}).count(),2);
   if(process.env.PAUI137_UNRESOLVED){
    assert.equal(await billing.getByRole('button',{name:'案件完了を確認'}).count(),0);
    assert.equal((await f.db.query('select status from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0].status,'review');
    assert.notEqual((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'closed');
    assert.equal((await f.db.query("select count(*)::int n from paui133_payment_basis_events where inquiry_id=$1 and event_kind='confirmed'",[f.inquiryId])).rows[0].n,0);
    assert.equal((await f.db.query('select count(*)::int n from pa_payment_records where inquiry_id=$1',[f.inquiryId])).rows[0].n,2);
    assert.equal((await f.db.query('select count(*)::int n from pa_payment_adjustments where inquiry_id=$1',[f.inquiryId])).rows[0].n,1);
    assert.equal(deliveries,0);assert.deepEqual(errors,[]);console.log(`PAUI-137 unresolved ${process.env.PAUI137_OVERPAY?'overpayment':'underpayment'} UI remains review: PASS`);return;
   }
   await billing.getByRole('button',{name:'入金を確認'}).click();dialog=page.getByRole('dialog',{name:'入金を確認'});
   await dialog.getByLabel('過去の記録を確認した内容（必須）').waitFor();
   const oldPayments=(await f.db.query('select * from pa_payment_records where inquiry_id=$1 order by id',[f.inquiryId])).rows;
   const oldAdjustments=(await f.db.query('select * from pa_payment_adjustments where inquiry_id=$1 order by id',[f.inquiryId])).rows;
   assert.equal((await f.db.query('select count(*)::int n from pa_payment_records where inquiry_id=$1',[f.inquiryId])).rows[0].n,2);
   assert.equal((await f.db.query('select delta_minor from pa_payment_adjustments where inquiry_id=$1',[f.inquiryId])).rows[0].delta_minor,-5000);
   await dialog.getByLabel('受領方法（必須）').selectOption('bank_transfer');
   await dialog.getByLabel('過去の記録を確認した内容（必須）').fill('合成の旧入金と訂正を照合して総額を確認');
   await dialog.getByLabel('この総額を実際に受け取ったことを確認しました（必須）').check();
   await dialog.getByRole('button',{name:'確認を記録する'}).click();await billing.getByText(/入金確認済み/u).waitFor();
   assert.equal((await f.db.query('select status from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0].status,'confirmed');
   assert.deepEqual((await f.db.query('select * from pa_payment_records where inquiry_id=$1 order by id',[f.inquiryId])).rows,oldPayments);
   assert.deepEqual((await f.db.query('select * from pa_payment_adjustments where inquiry_id=$1 order by id',[f.inquiryId])).rows,oldAdjustments);
   assert.notEqual((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'closed');
   if(process.env.PAUI133_MISMATCHED_LEGACY_HOLD){
    await f.db.query("update pa_case_commercial_state set settlement_state='difference_review',unresolved_changes=false,revision=revision+1 where inquiry_id=$1",[f.inquiryId]);
    await page.reload();await billing.getByText(/過去の精算に要確認が残っています/u).waitFor();
    assert.equal(await billing.getByRole('button',{name:'案件完了を確認'}).count(),0);
    await billing.getByRole('button',{name:'入金確認を取り消す'}).click();dialog=page.getByRole('dialog',{name:'入金確認の取消'});
    await dialog.getByLabel('取消理由（必須）').fill('過去の精算を再確認');await dialog.getByRole('button',{name:'理由を記録して取り消す'}).click();
    await billing.getByRole('button',{name:'入金を確認'}).click();dialog=page.getByRole('dialog',{name:'入金を確認'});
    await dialog.getByLabel('受領方法（必須）').selectOption('cash');
    await dialog.getByLabel('過去の記録を確認した内容（必須）').fill('合成の過去精算と受領を照合');
    await dialog.getByLabel('この総額を実際に受け取ったことを確認しました（必須）').check();await dialog.getByRole('button',{name:'確認を記録する'}).click();
    await billing.getByRole('button',{name:'案件完了を確認'}).waitFor();
    assert.equal(await billing.getByText(/過去の精算に要確認が残っています/u).count(),0);
    await billing.getByRole('button',{name:'案件完了を確認'}).click();dialog=page.getByRole('dialog',{name:'案件完了の確認'});
    await dialog.getByLabel('業務が終了したことを確認しました（必須）').check();await dialog.getByLabel('未解決の確認事項がないことを確認しました（必須）').check();
    await dialog.getByRole('button',{name:'確認して案件を完了'}).click();
    await waitForAsync(async()=>(await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status==='closed','DB case closed');
    assert.equal((await f.db.query('select settlement_state from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0].settlement_state,'difference_review');
    assert.equal(deliveries,0);assert.deepEqual(errors,[]);console.log('PAUI-133 legacy settlement explicit review in UI: PASS');return;
   }
   if(process.env.PAUI133_CLOSED_CANCEL){
    const current=(await f.db.query('select revision from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];
    await f.db.query('select public.paui133_close_business_case($1,$2,$3,$4,$5,$6)',[f.actor.id,f.inquiryId,current.revision,crypto.randomUUID(),'completed',null]);
    await page.reload();await billing.getByRole('button',{name:'入金確認を取り消す'}).click();dialog=page.getByRole('dialog',{name:'入金確認の取消'});
    await dialog.getByLabel('取消理由（必須）').fill('完了後の合成確認取消');await dialog.getByRole('button',{name:'理由を記録して取り消す'}).click();
    await billing.getByText(/未確認/u).waitFor();
    const basis=(await f.db.query('select status from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];
    assert.equal(basis.status,'unconfirmed');assert.equal((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'closed');
    const {filterCases}=await import('../../pa-ui/js/model.mjs');
    const model={id:f.inquiryId,status:'closed',case_type:'PA_EVENT',commercialSummary:{payment_status:basis.status}};
    assert.equal(filterCases([model],{review:'active'}).length,1);assert.equal(filterCases([model],{review:'action'}).length,1);
    assert.deepEqual((await f.db.query('select * from pa_payment_records where inquiry_id=$1 order by id',[f.inquiryId])).rows,oldPayments);
    assert.deepEqual((await f.db.query('select * from pa_payment_adjustments where inquiry_id=$1 order by id',[f.inquiryId])).rows,oldAdjustments);
    assert.equal(deliveries,0);assert.deepEqual(errors,[]);console.log('PAUI-133 completed case payment cancellation remains actionable: PASS');return;
   }
   if(process.env.PAUI133_LATE_LEGACY_REVIEW){
    if(process.env.PAUI133_LATE_AFTER_CLOSE){
     const current=(await f.db.query('select revision from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];
     await f.db.query('select public.paui133_close_business_case($1,$2,$3,$4,$5,$6)',[f.actor.id,f.inquiryId,current.revision,crypto.randomUUID(),'completed',null]);
    }
    await f.db.query("select public.pa_v5_adjust_payment($1,$2,null,$3,$4,-1000,'後からの合成訂正')",[f.actor.id,f.inquiryId,oldPayments[0].id,crypto.randomUUID()]);
    await page.reload();await billing.getByText(/要確認/u).first().waitFor();
    assert.equal(await billing.getByRole('button',{name:'案件完了を確認'}).count(),0);
    await billing.getByText('既存の入金原記録と訂正を確認').click();await billing.getByText('後からの合成訂正').waitFor();
    await billing.getByText('支払い確認の履歴').click();await billing.getByText(/既存入金記録の変更により要確認/u).waitFor();
    await billing.getByRole('button',{name:'入金を確認'}).click();dialog=page.getByRole('dialog',{name:'入金を確認'});
    await dialog.getByLabel('受領方法（必須）').selectOption('cash');
    await dialog.getByLabel('過去の記録を確認した内容（必須）').fill('後からの合成訂正を照合');
    await dialog.getByLabel('この総額を実際に受け取ったことを確認しました（必須）').check();
    await dialog.getByRole('button',{name:'確認を記録する'}).click();await billing.getByText(/入金確認済み/u).waitFor();
    const caseStatus=(await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status;
    if(process.env.PAUI133_LATE_AFTER_CLOSE){assert.equal(caseStatus,'closed');assert.equal(await billing.getByRole('button',{name:'案件完了を確認'}).count(),0);}
    else assert.notEqual(caseStatus,'closed');
    assert.equal((await f.db.query('select count(*)::int n from pa_payment_adjustments where inquiry_id=$1',[f.inquiryId])).rows[0].n,2);
    assert.equal(deliveries,0);assert.deepEqual(errors,[]);console.log('PAUI-133 late legacy correction UI review and reconfirm: PASS');return;
   }
   await billing.getByRole('button',{name:'入金確認を取り消す'}).click();dialog=page.getByRole('dialog',{name:'入金確認の取消'});
   await dialog.getByLabel('取消理由（必須）').fill('合成の再照合');await dialog.getByRole('button',{name:'理由を記録して取り消す'}).click();
   await billing.getByText(/未確認/u).waitFor();
   assert.equal((await f.db.query('select status from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0].status,'unconfirmed');
   assert.deepEqual((await f.db.query('select * from pa_payment_records where inquiry_id=$1 order by id',[f.inquiryId])).rows,oldPayments);
   assert.deepEqual((await f.db.query('select * from pa_payment_adjustments where inquiry_id=$1 order by id',[f.inquiryId])).rows,oldAdjustments);
   assert.equal(deliveries,0);assert.deepEqual(errors,[]);console.log('PAUI-133 legacy records browser and isolated DB: PASS');return;
  }
  await billing.getByRole('button',{name:'入金を確認'}).waitFor({timeout:3000}).catch(async e=>{console.error('after select:',await billing.innerText(),(await f.db.query('select revision,status from paui133_payment_basis')).rows);throw e;});await billing.getByRole('button',{name:'入金を確認'}).click();dialog=page.getByRole('dialog',{name:'入金を確認'});await dialog.getByLabel('受領方法（必須）').selectOption('bank_transfer');
  await dialog.getByLabel('この総額を実際に受け取ったことを確認しました（必須）').check();await dialog.getByRole('button',{name:'確認を記録する'}).click();await billing.getByText(/入金確認済み/u).waitFor();
  const basis=(await f.db.query('select * from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];assert.equal(basis.status,'confirmed');assert.equal(basis.document_id,document.id);
  await billing.getByRole('button',{name:'入金確認を取り消す'}).click();dialog=page.getByRole('dialog',{name:'入金確認の取消'});
  await dialog.getByLabel('取消理由（必須）').fill('合成の誤確認');await dialog.getByRole('button',{name:'理由を記録して取り消す'}).click();await billing.getByText(/未確認/u).waitFor();
  assert.equal((await f.db.query('select status from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0].status,'unconfirmed');
  assert.equal((await f.db.query('select count(*)::int n from paui133_payment_basis_events where inquiry_id=$1',[f.inquiryId])).rows[0].n,3);
  await billing.getByRole('button',{name:'請求書を登録・改訂'}).click();dialog=page.getByRole('dialog',{name:'請求書を登録・改訂'});
  await dialog.getByLabel('請求書PDF原本（必須）').setInputFiles({name:'偽装.pdf',mimeType:'text/html',buffer:Buffer.from('<script>parent.__invoicePreviewExecuted=true</script>')});
  await dialog.getByLabel('税込総額（円）（必須）').fill('110000');await dialog.getByRole('button',{name:'原本と金額を確認'}).click();
  dialog=page.getByRole('dialog',{name:'請求書原本と総額の確認'});const fakeInvoiceFrame=dialog.locator('iframe[title="登録する請求書PDF原本"]');
  assert.equal(await fakeInvoiceFrame.evaluate(async frame=>(await fetch(frame.src)).headers.get('content-type')),'application/pdf');
  await page.waitForTimeout(500);assert.equal(await page.evaluate(()=>Boolean(window.__invoicePreviewExecuted)),false);
  await dialog.getByRole('button',{name:'キャンセル'}).click();
  assert.equal((await f.db.query('select count(*)::int n from paui133_invoice_revisions where inquiry_id=$1',[f.inquiryId])).rows[0].n,0);
  await billing.getByRole('button',{name:'請求書を登録・改訂'}).click();dialog=page.getByRole('dialog',{name:'請求書を登録・改訂'});
  await dialog.getByLabel('請求書PDF原本（必須）').setInputFiles({name:'請求書.pdf',mimeType:'application/pdf',buffer:f.quote});
  await dialog.getByLabel('税込総額（円）（必須）').fill('110000');await dialog.getByRole('button',{name:'原本と金額を確認'}).click();
  dialog=page.getByRole('dialog',{name:'請求書原本と総額の確認'});await dialog.getByLabel('原本と総額が一致していることを確認しました（必須）').check();
  await dialog.getByLabel('支払い基準').selectOption('yes');await dialog.getByRole('button',{name:'確認して登録'}).click();
  await billing.getByText(/請求書.pdf/u).waitFor();assert.equal((await f.db.query('select source_kind from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0].source_kind,'invoice');
  await billing.getByRole('button',{name:'請求書 第1版の期限・予定日を変更'}).click();dialog=page.getByRole('dialog',{name:'請求書の支払期限・予定日'});
  await dialog.getByLabel('合意した支払期限（未確定の場合は空欄）').fill('2026-12-20');
  await dialog.getByLabel('先方から連絡された支払予定日').fill('2026-12-15');
  await dialog.getByLabel('変更理由（必須）').fill('合成の確認');await dialog.getByLabel('合意または先方連絡の根拠（必須）').fill('合成の顧客連絡');
  await dialog.getByRole('button',{name:'根拠を確認して変更'}).click();
  await billing.getByText(/合意した支払期限：2026-12-20/u).waitFor();await billing.getByText(/先方支払予定日：2026-12-15/u).waitFor();
  assert.deepEqual((await f.db.query('select due_date::text,customer_planned_payment_on::text from paui134_invoice_date_events')).rows[0],{due_date:'2026-12-20',customer_planned_payment_on:'2026-12-15'});
  await billing.getByRole('button',{name:'請求書 第1版を送る'}).click();dialog=page.getByRole('dialog',{name:'請求書メールを作成'});
  if(process.env.PAUI133_INVOICE_CAPACITY){
   await dialog.getByLabel('To',{exact:true}).fill('invoice@example.invalid');
   await dialog.locator('input[name=files]').setInputFiles({name:'大容量.dat',mimeType:'application/octet-stream',buffer:Buffer.alloc(3*1024*1024,65)});
   await dialog.getByText(/大容量.dat/).waitFor();await dialog.getByRole('button',{name:'送信内容を確認'}).click();
   await dialog.getByText('請求書原本を含む添付の合計が3 MiBを超えています。添付を減らしてください。',{exact:true}).waitFor();
   assert.equal(deliveries,0);assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where job_kind='invoice'")).rows[0].n,0);
   console.log('PAUI-133 invoice attachment total limit: PASS');return;
  }
  await dialog.getByLabel('To',{exact:true}).fill('invoice@example.invalid');await dialog.getByRole('button',{name:'送信内容を確認'}).click();
  await dialog.getByText('送信前の確認').waitFor();await dialog.getByLabel('宛先・件名・本文・添付・請求書を確認しました').check();
  let releaseFirst,markHeld;const firstHeld=new Promise(resolve=>{markHeld=resolve;});
  if(process.env.PAUI133_PREQUEUE_CLOSE_RACE){
   let held=false;
   await page.route('**/api/pa-mail?surface=commercial',async route=>{
    if(!held&&route.request().postDataJSON()?.action==='queue_invoice_draft_and_send'){
     held=true;markHeld();await new Promise(resolve=>{releaseFirst=resolve;});
    }
    await route.continue();
   });
  }
  await dialog.getByRole('button',{name:'確認した内容で送信する'}).click();
  if(process.env.PAUI133_PREQUEUE_CLOSE_RACE){
   await firstHeld;await dialog.getByRole('button',{name:'閉じる'}).click();
   await billing.getByRole('button',{name:'請求書 第1版を送る'}).click();dialog=page.getByRole('dialog',{name:'請求書メールを作成'});
   await dialog.getByLabel('To',{exact:true}).fill('invoice@example.invalid');await dialog.getByRole('button',{name:'送信内容を確認'}).click();
   await dialog.getByLabel('宛先・件名・本文・添付・請求書を確認しました').check();await dialog.getByRole('button',{name:'確認した内容で送信する'}).click();
   await dialog.getByText('送信済みです。履歴への反映を確認中です。').waitFor();
   const lateResponse=page.waitForResponse(response=>response.url().includes('/api/pa-mail?surface=commercial')&&response.request().postDataJSON()?.action==='queue_invoice_draft_and_send');
   releaseFirst();const late=await lateResponse;assert.equal((await late.json()).code,'stale_confirmation_preview');
   assert.equal(deliveries,1,'overlapping requests must not cause two deliveries');
   console.log('PAUI-133 pre-queue close and competing request: PASS');return;
  }
  if(process.env.PAUI133_INVOICE_DELAYED_CLOSE){
   await dialog.getByText('送信結果を確認しています…').waitFor();
   await waitForAsync(()=>page.evaluate(async()=>{const r=await fetch('/fixture/delivery-started');return (await r.text())==='yes';}),'provider started');
   await dialog.getByRole('button',{name:'閉じる'}).click();
   await billing.getByText('請求書 第1版の配送状態を確認してください。確認できるまで送信できません。').waitFor();
   assert.equal(await billing.getByRole('button',{name:'請求書 第1版を送る'}).count(),0,'processing delivery must hide resend while provider is pending');
   await page.evaluate(()=>fetch('/fixture/release-delivery'));
   await waitForAsync(()=>page.evaluate(async()=>{const s=await fetch('/fixture/snapshot').then(r=>r.json());return s.outbox.some(job=>job.job_kind==='invoice'&&job.state==='unknown');}),'invoice delivery unknown');
   await billing.getByText('請求書 第1版の配送状態を確認してください。確認できるまで送信できません。').waitFor();
   assert.equal(await billing.getByRole('button',{name:'請求書 第1版を送る'}).count(),0);assert.equal(deliveries,1);
   console.log('PAUI-133 closed during unknown invoice send refreshes outcome: PASS');return;
  }
  if(process.env.PAUI133_INVOICE_UNKNOWN_UI){
   await dialog.getByText('送信結果を確認できません。再送せず、この案件の配送履歴を確認してください。').waitFor();
   assert.equal(deliveries,1);assert.equal((await f.db.query("select state from pa_commercial_outbox where inquiry_id=$1 and job_kind='invoice'",[f.inquiryId])).rows[0].state,'unknown');
   await dialog.getByRole('button',{name:'閉じる'}).click();
   await billing.getByText('請求書 第1版の配送状態を確認してください。確認できるまで送信できません。').waitFor();
   assert.equal(await billing.getByRole('button',{name:'請求書 第1版を送る'}).count(),0);
   await page.reload();await billing.getByText('請求書 第1版の配送状態を確認してください。確認できるまで送信できません。').waitFor();
   assert.equal(await billing.getByRole('button',{name:'請求書 第1版を送る'}).count(),0);assert.equal(deliveries,1);
   const savedSnapshot=await page.evaluate(()=>fetch('/fixture/snapshot').then(r=>r.json())),originalJob=savedSnapshot.outbox[0];
   let mockSnapshot;
   await page.route('**/fixture/snapshot',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(mockSnapshot)}));
   const safeFailure={...originalJob,state:'failed',delivery_state:'failed_before_provider',provider_request_started:false,provider_response_received:false,provider_http_status:null,provider_message_id:null,provider_thread_id:null};
   for(const [label,jobs,shouldShow] of [
    ['other invoice', [{...originalJob,aggregate_id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'}],true],
    ['safe before provider', [safeFailure],true],
    ['ambiguous failure', [{...safeFailure,provider_request_started:true}],false],
    ['queued', [{...originalJob,state:'queued',delivery_state:null}],false],
    ['cancelled after provider start', [{...originalJob,state:'cancelled',delivery_state:null,last_error_code:'confirmation_revoked',provider_request_started:true}],false],
    ['missing outbox',undefined,false],
    ['sent', [{...originalJob,state:'sent',delivery_state:'sent'}],true]
   ]){
    mockSnapshot={...savedSnapshot,outbox:jobs};await page.reload();
    await billing.getByText('請求書 第1版',{exact:true}).first().waitFor();
    assert.equal(await billing.getByRole('button',{name:'請求書 第1版を送る'}).count(),shouldShow?1:0,label);
   }
   assert.equal(deliveries,1);
   console.log('PAUI-133 unknown invoice delivery remains blocked after reload: PASS');return;
  }
  await dialog.getByText('送信済みです。履歴への反映を確認中です。').waitFor();
  assert.equal(deliveries,1);await dialog.getByRole('button',{name:'閉じる'}).click();
  await billing.getByRole('button',{name:'入金を確認'}).click();dialog=page.getByRole('dialog',{name:'入金を確認'});
  await dialog.getByLabel('受領方法（必須）').selectOption('cash');await dialog.getByLabel('この総額を実際に受け取ったことを確認しました（必須）').check();await dialog.getByRole('button',{name:'確認を記録する'}).click();
  await billing.getByText(/入金確認済み/u).waitFor();assert.equal((await f.db.query("select count(*)::int n from paui133_payment_basis_events where method='cash'")).rows[0].n,1);
  await billing.getByRole('button',{name:'請求書を登録・改訂'}).click();dialog=page.getByRole('dialog',{name:'請求書を登録・改訂'});
  await dialog.getByLabel('請求書PDF原本（必須）').setInputFiles({name:'請求書改訂.pdf',mimeType:'application/pdf',buffer:f.quote});
  await dialog.getByLabel('税込総額（円）（必須）').fill('120000');await dialog.getByRole('button',{name:'原本と金額を確認'}).click();
  dialog=page.getByRole('dialog',{name:'請求書原本と総額の確認'});await dialog.getByLabel('原本と総額が一致していることを確認しました（必須）').check();
  await dialog.getByLabel('支払い基準').selectOption('yes');await dialog.getByRole('button',{name:'確認して登録'}).click();
  await billing.getByText(/要確認/u).first().waitFor({timeout:5000}).catch(async e=>{console.error('after invoice revision:',await billing.innerText(),(await f.db.query('select revision,status from paui133_payment_basis')).rows);throw e;});
  await billing.getByText(/合意した支払期限：2026-12-20/u).waitFor();
  await billing.getByRole('button',{name:'請求書 第2版の期限・予定日を変更'}).click();dialog=page.getByRole('dialog',{name:'請求書の支払期限・予定日'});
  assert.equal(await dialog.getByLabel('合意した支払期限（未確定の場合は空欄）').inputValue(),'');
  assert.equal(await dialog.getByLabel('先方から連絡された支払予定日').inputValue(),'');
  await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});
  assert.deepEqual((await f.db.query('select revision_number,amount_minor from paui133_invoice_revisions order by revision_number')).rows.map(x=>[x.revision_number,Number(x.amount_minor)]),[[1,110000],[2,120000]]);
  assert.equal((await f.db.query('select count(*)::int n from pa_payment_records')).rows[0].n,0);
  await billing.getByRole('button',{name:'入金を確認'}).click();dialog=page.getByRole('dialog',{name:'入金を確認'});
  await dialog.getByLabel('受領方法（必須）').selectOption('cash');await dialog.getByLabel('過去の記録を確認した内容（必須）').fill('合成の改訂額の全額受領を確認');
  await dialog.getByLabel('この総額を実際に受け取ったことを確認しました（必須）').check();await dialog.getByRole('button',{name:'確認を記録する'}).click();
  await billing.getByText(/入金確認済み/u).waitFor();
  assert.notEqual((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'closed');
  await billing.getByRole('button',{name:'案件完了を確認'}).click();dialog=page.getByRole('dialog',{name:'案件完了の確認'});
  await dialog.getByLabel('業務が終了したことを確認しました（必須）').check();await dialog.getByLabel('未解決の確認事項がないことを確認しました（必須）').check();
  await dialog.getByRole('button',{name:'確認して案件を完了'}).click();
  await waitForAsync(async()=>(await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status==='closed','DB case closed');
  const desk=await browser.newPage({viewport:{width:1440,height:900}}),deskErrors=[];desk.on('pageerror',e=>deskErrors.push(e.message));
  const summaryRead=desk.waitForResponse(r=>r.url().includes('desk-commercial-summary')&&r.status()===200);await desk.goto(base+'/pa-admin.html');await summaryRead;
  await desk.waitForFunction(()=>document.querySelector('#case-list')&&!document.querySelector('#case-list .case'));
  await billing.getByRole('button',{name:'入金確認を取り消す'}).click();dialog=page.getByRole('dialog',{name:'入金確認の取消'});
  await dialog.getByLabel('取消理由（必須）').fill('完了後の合成訂正');await dialog.getByRole('button',{name:'理由を記録して取り消す'}).click();
  await billing.getByText(/未確認/u).waitFor();
  assert.equal((await f.db.query('select status from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0].status,'unconfirmed');
  await desk.reload();await desk.locator(`[data-case="${f.inquiryId}"]`).getByText('支払い未確認').waitFor();
  await desk.locator('#toggle-filters').click();await desk.locator('#filter').selectOption('action');assert.equal(await desk.locator(`[data-case="${f.inquiryId}"]`).count(),1);
  await desk.evaluate(()=>fetch('/fixture/fail-summary'));await desk.reload();await desk.locator(`[data-case="${f.inquiryId}"]`).getByText('支払い状態未取得').waitFor();
  assert.deepEqual(deskErrors,[]);await desk.close();
  assert.equal((await f.db.query('select count(*)::int n from pa_payment_records')).rows[0].n,0);assert.equal((await f.db.query('select count(*)::int n from pa_contracts')).rows[0].n,0);
  assert.equal((await f.db.query('select status from pa_inquiries where id=$1',[f.inquiryId])).rows[0].status,'closed');assert.deepEqual(errors,[]);console.log('PAUI-133 payment browser to isolated DB: PASS');
 }finally{await browser?.close();if(server)await new Promise(r=>server.close(r));await f?.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
