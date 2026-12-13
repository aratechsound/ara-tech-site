'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const {setup}=require('../validate-pam-025-direct-confirmation.cjs');
const {createService,decryptSecret}=require('../../api/_pa-commercial.cjs');
const {createHandler}=require('../../api/_pa-commercial-handler.cjs');
const {createHandler:createContractHandler}=require('../../api/pa-contract.js');
const root=path.resolve(__dirname,'../..');
const source=fs.readFileSync(path.join(__dirname,'pa-est-006-preview.cjs'),'utf8');
const harness=Function('return ('+source.match(/const harness = ([\s\S]*?);\r?\nasync function counts/u)[1]+')')();
const deskHarness=(id,owner='fixture-owner')=>`<!doctype html><html lang="ja"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/pa-admin.css"><link rel="stylesheet" href="/pa-commercial.css"></head><body><main id="desk"></main><script type="module">
import{renderDeskConfirmationActions,renderDeskBillingActions}from'/js/pa-commercial-admin.js';import{createMailDraftStore}from'/pa-ui/js/mail-drafts.mjs';const current={id:'${id}',event_name:'テスト案件'};let controller=new AbortController();const draftStore=createMailDraftStore(sessionStorage);window.fixtureRefreshes=0;window.fixtureAbort=()=>controller.abort();
const context={case:current,signal:controller.signal,getCurrentCase:()=>current,getAccessToken:async()=> 'fixture-admin',openFileSearch:()=>{},confirmationDraft:draftStore.forCase('${owner}',current.id,'confirmation'),estimateDraft:draftStore.forCase('${owner}',current.id,'estimate'),
privacy:${process.env.PAUI132_CHANGE_UI?' {text:x=>x,money:x=>String(x),frame:(el,k,v)=>el.setAttribute(k,v),releaseFrame:()=>{},setAmount:(el,v)=>{if(v!=null)el.value=v},readAmount:el=>el.value,releaseAmount:()=>{}}':'undefined'},readSnapshot:async()=>{const r=await fetch('/api/pa-mail?surface=commercial',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer fixture-admin'},body:JSON.stringify({action:'snapshot',case_id:current.id})});return (await r.json()).result;},refreshCommercial:async()=>{window.fixtureRefreshes++;controller.abort();}};
window.fixtureBilling=()=>{controller=new AbortController();context.signal=controller.signal;context.refreshCommercial=async()=>{window.fixtureRefreshes++;await renderDeskBillingActions(document.querySelector('#desk'),context)};document.querySelector('#desk').replaceChildren();return renderDeskBillingActions(document.querySelector('#desk'),context)};window.fixtureRerender=()=>{controller=new AbortController();context.signal=controller.signal;const desk=document.querySelector('#desk');desk.replaceChildren();renderDeskConfirmationActions(desk,context);};renderDeskConfirmationActions(document.querySelector('#desk'),context);</script></body></html>`;
const readBody=req=>new Promise((resolve,reject)=>{const chunks=[];req.on('data',b=>chunks.push(b));req.on('end',()=>{try{resolve(JSON.parse(Buffer.concat(chunks)));}catch(e){reject(e);}});});
const adapt=res=>{res.status=n=>{res.statusCode=n;return res;};res.json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));return res;};return res;};
async function main(){
 let f,server,browser;const errors=[],actions=[];let deliveries=0,releasePreview,previewStarted,adminDenied=false;
 const previewWaiting=new Promise(resolve=>{previewStarted=resolve;});
 try{
  f=await setup();
  const estimateMode=Boolean(process.env.PAUI133_ESTIMATE);
  for(const name of [...(estimateMode?['20261204040858_paui114_preserve_active_confirmation.sql']:[]),'20261211090000_paui132_confirmation_attachments.sql','20261211091000_paui132_issue_confirmation.sql','20261211092000_paui132_claim_confirmation.sql',...(estimateMode?['20261211114000_paui132_estimate_composer_outbox.sql']:[])])
    await f.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8'));
  if(process.env.PAUI132_MANUAL_CASE){
   await f.db.exec("alter table pa_inquiries add column submission_source text; alter table pa_inquiries add column case_type text");
   await f.db.query("update pa_inquiries set email=null,submission_source='manual',case_type='PA_EVENT' where id=$1",[f.inquiryId]);
   await f.db.query('delete from pa_gmail_thread_links where inquiry_id=$1',[f.inquiryId]);
  }
  if(process.env.PAUI132_CHANGE_UI){
   await f.db.exec("alter table public.pa_inquiries add column case_type text default 'PA_EVENT'; alter table public.pa_inquiries add column schedule_result_delivery_id uuid");
   for(const name of ['20261204041245_paui114_change_agreement_settlement.sql','20261211100000_paui132_signed_changes.sql',...(process.env.PAUI132_AFTER_INVOICE?['20261210191538_paui133_payment_basis.sql','20261210230214_paui134_invoice_payment_dates.sql']:[])])await f.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8'));
  }
  if(!process.env.PAUI132_NEW_ESTIMATE)await f.createEstimate();
  const fetchImpl=async(url,options={})=>{
   const u=new URL(url);
   const table=u.pathname.split('/').at(-1);
   if(process.env.PAUI132_AFTER_INVOICE && (u.pathname.includes('/rpc/paui133_')||u.pathname.includes('/rpc/paui134_'))){
    const args=JSON.parse(options.body),keys=Object.keys(args);try{const result=await f.db.query(`select public.${table}(${keys.map((k,i)=>`${k} => $${i+1}`).join(',')}) result`,keys.map(k=>typeof args[k]==='object'&&args[k]!==null?JSON.stringify(args[k]):args[k]));return new Response(JSON.stringify(result.rows[0].result),{status:200});}catch(error){console.error('fixture rpc:',table,error.message);return new Response(JSON.stringify({message:error.message}),{status:400});}}
   if(process.env.PAUI132_AFTER_INVOICE && ['paui133_payment_basis','paui133_payment_basis_events','paui133_invoice_revisions','paui134_invoice_date_events'].includes(table)){
    const inquiry=u.searchParams.get('inquiry_id').slice(3),cursor=u.searchParams.get('id');const rows=(await f.db.query(`select * from public.${table} where inquiry_id=$1${cursor?` and id${cursor.startsWith('eq.')?'=':'>'}$2`:''} order by ${table==='paui133_payment_basis'?'revision':'id'} limit 100`,[inquiry,...(cursor?[cursor.slice(3)]:[])])).rows;
    return new Response(JSON.stringify(rows),{status:200});}
   if(u.pathname.endsWith('/paui132_confirmation_attachments')){
    const rows=(await f.db.query('select position,filename,mime_type,content,sha256 from paui132_confirmation_attachments where outbox_id=$1 and inquiry_id=$2 order by position',[u.searchParams.get('outbox_id').slice(3),u.searchParams.get('inquiry_id').slice(3)])).rows;
    return new Response(JSON.stringify(rows.map(x=>({...x,content:'\\x'+Buffer.from(x.content).toString('hex')}))),{status:200});
   }
   if(u.pathname.endsWith('/rpc/paui132_issue_confirmation')||u.pathname.endsWith('/rpc/paui132_queue_estimate_mail')){
    const fn=u.pathname.endsWith('/paui132_queue_estimate_mail')?'paui132_queue_estimate_mail':'paui132_issue_confirmation';
    const input=JSON.parse(options.body),keys=Object.keys(input),query=`select public.${fn}(${keys.map((k,i)=>`${k} => $${i+1}`).join(',')}) result`;
    const rows=await f.db.query(query,keys.map(k=>typeof input[k]==='object'?JSON.stringify(input[k]):input[k]));
    return new Response(JSON.stringify(rows.rows[0].result),{status:200});
   }
   return f.fetchImpl(url,options);
  };
  const kinds=[['pdf','application/pdf'],['csv','text/csv'],['xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],['docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document'],['png','image/png'],['txt','text/plain']];
  let extras=process.env.PAUI132_MANY_ATTACHMENTS?Array.from({length:11},(_,i)=>({name:`資料${i}.${kinds[i%kinds.length][0]}`,mimeType:kinds[i%kinds.length][1],buffer:Buffer.from(`fixture-${i}`)})):[{name:'資料.txt',mimeType:'text/plain',buffer:Buffer.from('first')},{name:'資料.txt',mimeType:'text/plain',buffer:Buffer.from('second')}];
  if(process.env.PAUI132_CAPACITY_TEST)extras=[{name:'大容量.dat',mimeType:'application/octet-stream',buffer:Buffer.alloc(3*1024*1024,65)}];
  if(process.env.PAUI132_CAPACITY_EXACT)extras=[{name:'容量境界.dat',mimeType:'application/octet-stream',buffer:Buffer.alloc(3*1024*1024-f.quote.length,65)}];
  if(process.env.PAUI132_REAL_PDF_IMAGE)extras=[
   {name:'別資料.pdf',mimeType:'application/pdf',buffer:f.quote},
   {name:'画素.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgqP8PAAIBAX+15rfNAAAAAElFTkSuQmCC','base64')},
   {name:'表.csv',mimeType:'text/csv',buffer:Buffer.from('項目,値\r\n合成,123\r\n','utf8')},
   {name:'表計算.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:fs.readFileSync(path.join(root,'tests/fixtures/paui134/fixture.xlsx'))},
   {name:'文書.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',buffer:fs.readFileSync(path.join(root,'tests/fixtures/paui134/fixture.docx'))}
  ];
  let expectedQuote=f.quote;
  const service=createService({fetchImpl,sendTransport:async(job,files,trace)=>{
   deliveries++;if(process.env.PAUI132_CHANGE_UI){assert.equal(job.job_kind,'change_proposal');assert.equal(files.length,1);assert.deepEqual(Buffer.from(files[0].data,'base64url'),f.quote);return {gmail_message_id:'fake_change_1',gmail_thread_id:'thread_123'};}assert.equal(job.recipient,'changed@example.invalid');assert.equal(files.length,extras.length+1);
   assert.deepEqual(Buffer.from(files[0].data,'base64url'),expectedQuote);
   assert.deepEqual(files.slice(1).map(file=>Buffer.from(file.data,'base64url').toString()),extras.map(file=>file.buffer.toString()));
   assert.deepEqual(files.slice(1).map(file=>file.filename),extras.map(file=>file.name));
   if(process.env.PAUI133_ESTIMATE_UNKNOWN){trace.provider_http_status=503;trace.provider_response_received=true;throw Error('synthetic provider outcome unknown');}
   return {gmail_message_id:'fake_browser_1',gmail_thread_id:'fake_thread_1'};
  }});
  if(process.env.PAUI132_RECOVERY_ACTIVE){
   const input={case_id:f.inquiryId,recipient:'changed@example.invalid',subject:'確認',body:'合成本文',attachments:[]};
   const preview=await service.confirmationDraftPreview(input,f.actor);
   const issued=await service.issueDraftConfirmation({...input,preview_fingerprint:preview.fingerprint,operation_id:require('node:crypto').randomUUID()},f.actor);
   if(process.env.PAUI132_RECOVERY_ACCEPTED){const token=issued.secret_url_returned_once.split('#')[1],offer=(await f.db.query('select snapshot_sha256 from pa_contract_offers where id=$1',[issued.id])).rows[0];await f.contract.accept({token,offer_id:issued.id,snapshot_sha256:offer.snapshot_sha256,confirmer_name:'合成確認者',agree:true});}

  }
  const safeService=new Proxy(service,{get:(target,property)=>property==='snapshot'?async(...args)=>({...await target.snapshot(...args),...(process.env.PAUI132_RECOVERY_ACCEPTED?{summary:{inquiry_id:f.inquiryId,accepted_estimate_version:1}}:{}),related_materials:[],...(process.env.PAUI132_AFTER_INVOICE?{can_reopen_paid_case:true}:{})}):target[property]});
  if(process.env.PAUI132_AFTER_INVOICE)process.env.PA_MAIL_OWNER_USER_ID=f.actor.id;
  const handler=createHandler({service:safeService,admin:async()=>{if(adminDenied)throw Error('not_authorized');return f.actor;},rate:async()=>({allowed:true})});
  const contractHandler=createContractHandler({service:f.contract,admin:async()=>{throw Error('not_authorized');},rate:async()=>({allowed:true})});
  server=http.createServer(async(req,res)=>{try{
   const url=new URL(req.url,'http://localhost');
   if(url.pathname==='/harness.html'){
    const caseId=url.searchParams.get('case')||f.inquiryId,owner=url.searchParams.get('owner')||'fixture-owner';
    assert([f.inquiryId,f.otherId].includes(caseId));assert(['fixture-owner','other-fixture-owner'].includes(owner));
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(process.env.PAUI132_DESK?deskHarness(caseId,owner):harness(caseId));}
   if(url.pathname==='/api/pa-mail'){
    const body=await readBody(req);actions.push(body.action);
    if((process.env.PAUI132_DELAYED_PREVIEW||process.env.PAUI132_ABORT_PREVIEW)&&body.action==='confirmation_draft_preview'&&!releasePreview){
      await new Promise(resolve=>{releasePreview=resolve;previewStarted();});
    }
    return handler({...req,body},adapt(res));}
   if(url.pathname==='/api/pa-contract'){const body=await readBody(req);return contractHandler({...req,body},adapt(res));}
   const file=path.resolve(root,decodeURIComponent(url.pathname.slice(1)));assert(file.startsWith(root+path.sep));
   if(!fs.existsSync(file)){res.writeHead(404);return res.end();}
   const type={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.html':'text/html'}[path.extname(file)]||'application/octet-stream';
   res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});fs.createReadStream(file).pipe(res);
  }catch(e){res.writeHead(500);res.end(e.message);}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${server.address().port}`;
  process.env.ALLOWED_ORIGINS=base;process.env.PA_PUBLIC_ORIGIN=base;
  browser=await chromium.launch({headless:!process.env.PAUI132_QUOTE_HEADFUL,...(process.env.PA_CHROME_EXECUTABLE?{executablePath:process.env.PA_CHROME_EXECUTABLE}:{})});
  const browserContext=await browser.newContext({viewport:{width:1440,height:900}}),page=await browserContext.newPage();page.on('pageerror',error=>errors.push(error.message));
  if(process.env.PAUI132_REAL_PDF_IMAGE){
   const {PDFDocument}=require('pdf-lib');assert((await PDFDocument.load(extras[0].buffer)).getPageCount()>0);
   assert.equal(await page.evaluate(data=>new Promise(resolve=>{const image=new Image();image.onload=()=>resolve(image.naturalWidth===1&&image.naturalHeight===1);image.onerror=()=>resolve(false);image.src='data:image/png;base64,'+data;}),extras[1].buffer.toString('base64')),true);
   assert.equal(extras[2].buffer.toString('utf8'),'項目,値\r\n合成,123\r\n');
   assert.equal(extras[3].buffer.subarray(0,4).toString('hex'),'504b0304');assert.equal(extras[4].buffer.subarray(0,4).toString('hex'),'504b0304');
  }
  const buttonName=estimateMode?'見積書PDFを送る':'正式受注確認へ進む';
  await page.goto(base+'/harness.html');
  if(process.env.PAUI132_CHANGE_UI){
   const crypto=require('node:crypto'), {PDFDocument,StandardFonts}=require('pdf-lib');
   const makeInvoice=async amount=>{const doc=await PDFDocument.create(),font=await doc.embedFont(StandardFonts.Helvetica),page=doc.addPage();page.drawText('INVOICE TOTAL JPY '+amount,{x:50,y:700,size:18,font});return Buffer.from(await doc.save());};
   const invoice1=await makeInvoice(110000),invoice2=await makeInvoice(120000);
   const hash=crypto.createHash('sha256').update(invoice1).digest('hex');
   const invoiceSql='select public.paui133_register_invoice($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) result';
   let firstInvoice;
   if(process.env.PAUI132_AFTER_INVOICE){firstInvoice=(await f.db.query(invoiceSql,[f.actor.id,f.inquiryId,0,crypto.randomUUID(),crypto.randomUUID(),crypto.randomUUID(),'請求書1.pdf',invoice1.toString('base64'),hash,110000,true,false])).rows[0].result;}
   const contractBefore=(await f.db.query('select * from pa_contracts where inquiry_id=$1',[f.inquiryId])).rows;
   await page.getByRole('button',{name:'受注後の変更提案',exact:true}).click();
   const proposal=page.getByRole('dialog',{name:'受注後の変更提案'});
   await proposal.getByLabel('変更差額（円）').fill(process.env.PAUI132_CHANGE_AMOUNT||'10000');await proposal.getByLabel('変更条件').fill('合成の追加機材');
   await proposal.locator('input[type=file]').setInputFiles({name:'変更.pdf',mimeType:'application/pdf',buffer:f.quote});
   await proposal.getByRole('button',{name:'送信内容を確認'}).click();
   const preview=page.getByRole('dialog',{name:'変更提案の送付内容'});
   await preview.getByText('変更.pdf').waitFor();await preview.getByRole('button',{name:'変更提案を送信する'}).click();
   await page.waitForFunction(()=>window.fixtureRefreshes>0);await page.reload();
   await page.getByRole('button',{name:'変更合意を記録',exact:true}).click();
   const agreement=page.getByRole('dialog',{name:'変更合意を記録'});
   await agreement.getByLabel('合意根拠').selectOption('customer_email');await agreement.getByLabel('メールID・記録番号').fill('合成の合意');
   await agreement.getByRole('button',{name:'確認した合意を記録'}).click();await page.waitForFunction(()=>window.fixtureRefreshes>0);
   const changes=(await f.db.query('select state,agreed_amount_minor from pa_change_orders where inquiry_id=$1',[f.inquiryId])).rows;
   assert.equal(changes.length,1);assert.equal(changes[0].state,'agreed');assert.equal(Number(changes[0].agreed_amount_minor),Number(process.env.PAUI132_CHANGE_AMOUNT||'10000'));
   assert.deepEqual((await f.db.query('select * from pa_contracts where inquiry_id=$1',[f.inquiryId])).rows,contractBefore);
   assert.equal(deliveries,1);assert.deepEqual(errors,[]);
   if(process.env.PAUI132_AFTER_INVOICE){
    const basisBefore=(await f.db.query('select * from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];assert.equal(Number(basisBefore.amount_minor),110000);
    await page.reload();await page.evaluate(()=>window.fixtureBilling());
    const billing=page.locator('#desk');await billing.getByRole('button',{name:'請求書を登録・改訂'}).click({timeout:10000}).catch(async e=>{console.error('billing diagnostic:',await billing.innerText());throw e;});
    let invoice=page.getByRole('dialog',{name:'請求書を登録・改訂'});
    await invoice.getByLabel('請求書PDF原本（必須）').setInputFiles({name:'請求書2.pdf',mimeType:'application/pdf',buffer:invoice2});
    await invoice.getByLabel('税込総額（円）（必須）').fill('120000');await invoice.getByRole('button',{name:'原本と金額を確認'}).click();
    invoice=page.getByRole('dialog',{name:'請求書原本と総額の確認'});await invoice.getByLabel('原本と総額が一致していることを確認しました（必須）').check();
    await invoice.getByLabel('支払い基準').selectOption('yes');await invoice.getByRole('button',{name:'確認して登録'}).click();
    await page.waitForFunction(()=>window.fixtureRefreshes>0);await billing.getByText(/要確認|未確認/u).first().waitFor();
    const versions=(await f.db.query('select revision_number,amount_minor from paui133_invoice_revisions where inquiry_id=$1 order by revision_number',[f.inquiryId])).rows;
    assert.deepEqual(versions.map(v=>[v.revision_number,Number(v.amount_minor)]),[[1,110000],[2,120000]]);
    const originals=(await f.db.query('select i.revision_number,d.content from paui133_invoice_revisions i join pa_commercial_documents d on d.id=i.document_id where i.inquiry_id=$1 order by i.revision_number',[f.inquiryId])).rows;
    assert.deepEqual(Buffer.from(originals[0].content),invoice1);assert.deepEqual(Buffer.from(originals[1].content),invoice2);assert.notDeepEqual(invoice1,invoice2);
    const selected=(await f.db.query('select source_id,amount_minor,status from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0];assert.equal(Number(selected.amount_minor),120000);assert.notEqual(selected.source_id,basisBefore.source_id);
    assert.deepEqual((await f.db.query('select * from pa_contracts where inquiry_id=$1',[f.inquiryId])).rows,contractBefore);
    console.log('PAUI-132 change after invoice and explicit revised invoice basis PASS');
   }
   console.log('PAUI-132 synthetic signed change UI PASS');return;
  }
  if(process.env.PAUI132_RECOVERY_CURRENT){
   const before=(await f.db.query('select current_estimate_revision_id from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0].current_estimate_revision_id;
   const contractsBefore=(await f.db.query('select * from pa_contracts where inquiry_id=$1 order by id',[f.inquiryId])).rows;
   const sendsBeforeRecovery=f.state.sendCount;
   await page.getByRole('button',{name:process.env.PAUI132_RECOVERY_ACCEPTED?'送信済み見積を履歴に登録':'送信済みメールから見積を登録',exact:true}).click({timeout:10000}).catch(async e=>{console.error('desk diagnostic:',await page.locator('#desk').innerText());throw e;});
   const recovery=page.getByRole('dialog',{name:'送信済みメールから見積を登録'});
   await recovery.getByRole('combobox',{name:'送信済みPDF'}).waitFor();
   if(process.env.PAUI132_RECOVERY_ACTIVE){assert.equal(await recovery.getByRole('radio',{name:'現在の見積として登録'}).count(),0);await recovery.getByRole('radio',{name:'過去の見積として取り込む'}).check();}else await recovery.getByRole('radio',{name:'現在の見積として登録'}).check();
   const manual=recovery.getByLabel('見積金額（円）',{exact:false});
   await page.waitForFunction(()=>!document.querySelector('.pa-recovery-dialog button[type=submit]')?.disabled||!document.querySelector('.pa-recovery-dialog input[name=amount]')?.disabled);
   if(await manual.isVisible())await manual.fill('110000');
   await recovery.getByRole('button',{name:'再送せず登録'}).click();await recovery.waitFor({state:'detached'});
   const state=(await f.db.query('select current_estimate_revision_id from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0];
   if(process.env.PAUI132_RECOVERY_ACTIVE)assert.equal(state.current_estimate_revision_id,before);else assert.notEqual(state.current_estimate_revision_id,before);
   const evidence=(await f.db.query('select registration_mode,gmail_message_id,gmail_attachment_id,estimate_revision_id from pa_estimate_delivery_evidence where inquiry_id=$1',[f.inquiryId])).rows;
   assert.equal(evidence.length,1);assert.equal(evidence[0].gmail_message_id,'direct_sent_001');assert.equal(evidence[0].gmail_attachment_id,'attachment_1');assert.equal(evidence[0].registration_mode,process.env.PAUI132_RECOVERY_ACTIVE?'historical':'current');if(!process.env.PAUI132_RECOVERY_ACTIVE)assert.equal(evidence[0].estimate_revision_id,state.current_estimate_revision_id);
   const original=(await f.db.query('select d.content from pa_estimate_revisions e join pa_commercial_documents d on d.id=e.document_id where e.id=$1',[evidence[0].estimate_revision_id])).rows[0];
   assert.deepEqual(Buffer.from(original.content),f.quote);assert.equal(deliveries,0);assert.equal(f.state.sendCount,sendsBeforeRecovery);assert.deepEqual((await f.db.query('select * from pa_contracts where inquiry_id=$1 order by id',[f.inquiryId])).rows,contractsBefore);assert.deepEqual(errors,[]);
   await page.reload();
   await page.getByRole('button',{name:'登録済みの見積を訂正',exact:true}).click();
   const correction=page.getByRole('dialog',{name:'送信済み見積の登録内容を訂正'});
   await correction.getByLabel('見積の版').selectOption(evidence[0].estimate_revision_id);
   await correction.getByLabel('訂正理由').fill('合成の見積登録訂正');
   await correction.getByRole('button',{name:'訂正を記録'}).click();
   await page.waitForFunction(()=>window.fixtureRefreshes>0);
   assert.equal((await f.db.query('select count(*)::int n from pa_estimate_import_corrections where estimate_revision_id=$1',[evidence[0].estimate_revision_id])).rows[0].n,1);
   assert.deepEqual((await f.db.query('select * from pa_contracts where inquiry_id=$1 order by id',[f.inquiryId])).rows,contractsBefore);
   assert.equal((await f.db.query('select current_estimate_revision_id from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0].current_estimate_revision_id,process.env.PAUI132_RECOVERY_ACTIVE?before:null);
   assert.equal(deliveries,0);assert.equal(f.state.sendCount,sendsBeforeRecovery);assert.deepEqual(errors,[]);
   await page.reload();
   await page.getByRole('button',{name:process.env.PAUI132_RECOVERY_ACCEPTED?'送信済み見積を履歴に登録':'送信済みメールから見積を登録',exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'登録済みの見積を訂正',exact:true}).count(),0);
   console.log('PAUI-132 desk estimate recovery '+(process.env.PAUI132_RECOVERY_ACCEPTED?'accepted':process.env.PAUI132_RECOVERY_ACTIVE?'active':'current')+': PASS');return;
  }
  await page.getByRole('button',{name:buttonName,exact:true}).click();
  const dialog=page.getByRole('dialog',{name:estimateMode?'見積メールを作成':'正式受注メールを作成'});
  if(process.env.PAUI132_NEW_ESTIMATE){
   await dialog.getByLabel('To',{exact:true}).fill('changed@example.invalid');
   await dialog.getByLabel('件名',{exact:true}).fill('見積原本の確認');
   await dialog.getByRole('button',{name:'送信内容を確認'}).click();
   await dialog.getByText('先にこの画面で見積原本と金額を確認・登録してください。').waitFor();
   assert.equal(await dialog.locator('[data-review]').isVisible(),false);
   assert.equal(actions.filter(action=>action==='confirmation_draft_preview').length,0);
   assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers')).rows[0].n,0);
   assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n,0);
   await dialog.getByLabel('見積PDF原本').setInputFiles({name:'偽装.pdf',mimeType:'text/html',buffer:Buffer.from('<script>parent.__quotePreviewExecuted=true</script>')});
   const quoteFrame=dialog.locator('iframe[title="選択した見積原本"]');
   assert.equal(await quoteFrame.evaluate(async frame=>(await fetch(frame.src)).headers.get('content-type')),'application/pdf');
   await page.waitForTimeout(500);
   assert.equal(await page.evaluate(()=>Boolean(window.__quotePreviewExecuted)),false);
   await dialog.getByLabel('見積PDF原本').setInputFiles({name:'新規見積.pdf',mimeType:'application/pdf',buffer:f.quote});
   await dialog.getByLabel('税込見積金額（円）').fill('110000');
   assert.equal(await dialog.getByRole('button',{name:'見積原本を登録'}).isDisabled(),true);
   assert.equal(await dialog.locator('iframe[title="選択した見積原本"]').isVisible(),true);
   assert.equal(await dialog.locator('iframe[title="選択した見積原本"]').getAttribute('referrerpolicy'),'no-referrer');
   if(process.env.PAUI132_QUOTE_PREVIEW_SCREENSHOT){await page.waitForTimeout(1000);await page.screenshot({path:process.env.PAUI132_QUOTE_PREVIEW_SCREENSHOT});}
   await dialog.getByLabel('PDF原本と税込金額が一致することを確認しました').check();
   await dialog.getByRole('button',{name:'見積原本を登録'}).click();
   await dialog.getByText('見積原本を登録しました。メールの編集を続けてください。').waitFor();
   assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n,0);
  }
  await dialog.getByLabel('To',{exact:true}).fill('changed@example.invalid');await dialog.getByLabel('件名',{exact:true}).fill('変更した件名');await dialog.getByLabel('本文',{exact:true}).fill('自由な本文');
  await dialog.locator('input[name=files]').setInputFiles(extras);
  if(process.env.PAUI132_AUTH_DENIED_PREVIEW){
   await dialog.getByText('資料.txt（1 KB）').first().waitFor();adminDenied=true;
   await dialog.getByRole('button',{name:'送信内容を確認'}).click();
   await dialog.getByRole('status').getByText(/確認できません/u).waitFor();
   assert.equal(await dialog.locator('[data-review]').isVisible(),false);
   assert.equal(await dialog.getByLabel('本文',{exact:true}).inputValue(),'自由な本文');
   assert.equal(deliveries,0);assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n,0);
   adminDenied=false;await page.reload();await page.getByRole('button',{name:'正式受注確認へ進む',exact:true}).click();
   assert.equal(await dialog.getByLabel('To',{exact:true}).inputValue(),'changed@example.invalid');
   assert.equal(await dialog.getByLabel('本文',{exact:true}).inputValue(),'自由な本文');
   assert.equal(await dialog.locator('[data-missing] li').count(),2);
   assert.equal(await dialog.getByRole('button',{name:'送信内容を確認'}).isDisabled(),true);
   assert.equal(deliveries,0);assert.deepEqual(errors,[]);
   console.log('PAUI-132 denied preview preserves draft without send: PASS');return;
  }
  if(process.env.PAUI132_ABORT_PREVIEW){
   await dialog.getByRole('button',{name:'送信内容を確認'}).click();await previewWaiting;
   await page.evaluate(()=>window.fixtureAbort());releasePreview();await dialog.waitFor({state:'detached'});
   await page.reload();await page.getByRole('button',{name:'正式受注確認へ進む',exact:true}).click();
   assert.equal(await dialog.getByLabel('To',{exact:true}).inputValue(),'changed@example.invalid');
   assert.equal(await dialog.getByLabel('本文',{exact:true}).inputValue(),'自由な本文');
   assert.equal(await dialog.locator('[data-missing] li').count(),2);
   assert.equal(await dialog.getByRole('button',{name:'送信内容を確認'}).isDisabled(),true);
   assert.equal(deliveries,0);assert.equal(f.state.sendCount,0);assert.deepEqual(errors,[]);
   console.log('PAUI-132 interrupted preview preserves isolated draft: PASS');return;
  }
  if(process.env.PAUI132_DELAYED_PREVIEW){
   await dialog.getByRole('button',{name:'送信内容を確認'}).click();await previewWaiting;
   await dialog.getByLabel('本文',{exact:true}).fill('応答待ちの間に変更した本文');releasePreview();
   await dialog.getByRole('button',{name:'送信内容を確認'}).waitFor({state:'visible'});
   await page.waitForFunction(()=>!document.querySelector('[data-preview]').disabled);
   assert.equal(await dialog.locator('[data-review]').isVisible(),false);
   assert.equal(await dialog.getByLabel('本文',{exact:true}).inputValue(),'応答待ちの間に変更した本文');
   await dialog.getByRole('button',{name:'送信内容を確認'}).click();
   await dialog.getByText('確認リンクは発行時に自動で入ります。').waitFor();
   assert.match(await dialog.locator('[data-body]').innerText(),/応答待ちの間に変更した本文/u);
   assert.equal(deliveries,0);assert.equal(f.state.sendCount,0);assert.deepEqual(errors,[]);
   console.log('PAUI-132 stale preview after draft editing rejected: PASS');return;
  }
  if(process.env.PAUI132_CASE_SWITCH){
   await dialog.getByText('資料.txt（1 KB）').first().waitFor();
   await page.goto(base+'/harness.html?case='+f.otherId);
   await page.getByRole('button',{name:'正式受注確認へ進む',exact:true}).click();
   const other=page.getByRole('dialog',{name:'正式受注メールを作成'});
   assert.notEqual(await other.getByLabel('To',{exact:true}).inputValue(),'changed@example.invalid');
   assert.notEqual(await other.getByLabel('本文',{exact:true}).inputValue(),'自由な本文');
   await other.getByLabel('To',{exact:true}).fill('other-case@example.invalid');await other.getByLabel('本文',{exact:true}).fill('別案件の合成本文');
   await page.goto(base+'/harness.html?owner=other-fixture-owner');
   await page.getByRole('button',{name:'正式受注確認へ進む',exact:true}).click();
   assert.notEqual(await dialog.getByLabel('To',{exact:true}).inputValue(),'changed@example.invalid');
   assert.notEqual(await dialog.getByLabel('本文',{exact:true}).inputValue(),'自由な本文');
   await page.goto(base+'/harness.html?case='+f.inquiryId);
   await page.getByRole('button',{name:'正式受注確認へ進む',exact:true}).click();
   assert.equal(await dialog.getByLabel('To',{exact:true}).inputValue(),'changed@example.invalid');
   assert.equal(await dialog.getByLabel('本文',{exact:true}).inputValue(),'自由な本文');
   assert.equal(await dialog.locator('[data-missing] li').count(),2);
   assert.equal(await dialog.getByRole('button',{name:'送信内容を確認'}).isDisabled(),true);
   assert.equal(deliveries,0);assert.equal(f.state.sendCount,0);assert.deepEqual(errors,[]);
   console.log('PAUI-132 isolated draft case switch and attachment reselection: PASS');return;
  }
  if(process.env.PAUI132_CAPACITY_TEST){
   await dialog.getByText(/大容量.dat/).waitFor();
   await dialog.getByRole('button',{name:'送信内容を確認'}).click();
   await dialog.getByText('見積原本を含む添付の合計が3 MiBを超えています。添付を減らしてください。',{exact:true}).waitFor({timeout:10000}).catch(async e=>{console.error('capacity status:',await dialog.locator('[role=status]').textContent());throw e;});
   assert.equal(deliveries,0);assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n,0);
   console.log('PAUI-132 quote and attachment total limit: PASS');return;
  }
  if(process.env.PAUI132_ATTACHMENT_EDIT){
   assert.equal(extras.length,2);await dialog.getByRole('button',{name:'資料.txtを削除'}).nth(1).waitFor();await dialog.getByRole('button',{name:'資料.txtを削除'}).first().click();
   assert.equal(await dialog.getByRole('button',{name:'資料.txtを削除'}).count(),1);
   await dialog.locator('input[name=files]').setInputFiles(extras[0]);
   await dialog.getByRole('button',{name:'資料.txtを削除'}).nth(1).waitFor();
   assert.equal(await dialog.getByRole('button',{name:'資料.txtを削除'}).count(),2);
   extras=[extras[1],extras[0]];
  }
  if(process.env.PAUI132_RELOAD){
   await dialog.getByText('資料.txt（1 KB）').first().waitFor();
   await page.reload();await page.getByRole('button',{name:buttonName,exact:true}).click();
   assert.equal(await dialog.getByLabel('To',{exact:true}).inputValue(),'changed@example.invalid');
   assert.equal(await dialog.getByLabel('本文',{exact:true}).inputValue(),'自由な本文');
   assert.equal(await dialog.locator('[data-missing] li').count(),2);
   assert.equal(await dialog.getByRole('button',{name:'送信内容を確認'}).isDisabled(),true);
   await dialog.locator('input[name=files]').setInputFiles([{name:'資料.txt',mimeType:'text/plain',buffer:Buffer.from('first')},{name:'資料.txt',mimeType:'text/plain',buffer:Buffer.from('second')}]);
   await dialog.locator('[data-missing] li').first().waitFor({state:'detached'});
  }
  await dialog.getByRole('button',{name:'送信内容を確認'}).click();
  if(estimateMode)await dialog.getByText('送信前の確認').waitFor();else await dialog.getByText('確認リンクは発行時に自動で入ります。').waitFor();
  assert.match(await dialog.innerText(),/changed@example\.invalid/u);assert.match(await dialog.innerText(),/110,000/u);
  await dialog.getByRole('button',{name:'編集に戻る'}).click();
  await page.setViewportSize({width:390,height:900});
  assert.equal(await dialog.getByLabel('本文',{exact:true}).inputValue(),'自由な本文');
  await dialog.getByRole('button',{name:'送信内容を確認'}).click();
  if(estimateMode)await dialog.getByText('送信前の確認').waitFor();else await dialog.getByText('確認リンクは発行時に自動で入ります。').waitFor();
  assert.equal(deliveries,0);await dialog.getByRole('checkbox').check();
  if(process.env.PAUI132_FORMAL_TWO_TABS){
   const other=await page.context().newPage();other.on('pageerror',error=>errors.push(error.message));await other.goto(base+'/harness.html');
   await other.getByRole('button',{name:'正式受注確認へ進む',exact:true}).click();
   const otherDialog=other.getByRole('dialog',{name:'正式受注メールを作成'});
   await otherDialog.getByLabel('To',{exact:true}).fill('changed@example.invalid');
   await otherDialog.getByLabel('件名',{exact:true}).fill('変更した件名');await otherDialog.getByLabel('本文',{exact:true}).fill('自由な本文');
   await otherDialog.locator('input[name=files]').setInputFiles(extras);await otherDialog.getByRole('button',{name:'送信内容を確認'}).click();
   await otherDialog.getByText('確認リンクは発行時に自動で入ります。').waitFor();await otherDialog.getByRole('checkbox').check();
   await dialog.getByRole('button',{name:'確認した内容で送信する'}).click();
   await dialog.getByText('送信済みです。履歴への反映を確認中です。').waitFor();
   if(process.env.PAUI132_FORMAL_TWO_TABS_REVOKE){
    const offer=(await f.db.query('select id from pa_contract_offers where inquiry_id=$1',[f.inquiryId])).rows[0];
    await service.revoke({case_id:f.inquiryId,offer_id:offer.id,operation_id:require('node:crypto').randomUUID(),reason:'合成の条件見直し'},f.actor);
    assert.equal((await f.db.query('select state from pa_contract_tokens where offer_id=$1',[offer.id])).rows[0].state,'revoked');
   }
   const competingResponse=other.waitForResponse(response=>response.url().includes('/api/pa-mail?surface=commercial')&&response.request().postDataJSON()?.action==='issue_draft_confirmation_and_send');
   await otherDialog.getByRole('button',{name:'確認した内容で送信する'}).click();
   const rejected=await competingResponse;assert.notEqual(rejected.status(),200);assert.match((await rejected.json()).code,/confirmation_already_active|stale_confirmation_preview/u);
   assert.equal(deliveries,1);assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers where inquiry_id=$1',[f.inquiryId])).rows[0].n,1);
   assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where inquiry_id=$1 and job_kind='confirmation'",[f.inquiryId])).rows[0].n,1);
   if(process.env.PAUI132_FORMAL_TWO_TABS_REVOKE){
    await otherDialog.getByText('内容が変更されています。画面を閉じ、最新状態を確認してください。').waitFor();
    await otherDialog.getByRole('button',{name:'閉じる'}).click();await otherDialog.waitFor({state:'detached'});
    await other.waitForFunction(()=>window.fixtureRefreshes===1);await other.evaluate(()=>window.fixtureRerender());
    await other.getByRole('button',{name:'正式受注確認へ進む',exact:true}).click();
    assert.equal(await otherDialog.getByLabel('To',{exact:true}).inputValue(),'changed@example.invalid');
    assert.equal(await otherDialog.getByLabel('件名',{exact:true}).inputValue(),'変更した件名');
    assert.equal(await otherDialog.getByLabel('本文',{exact:true}).inputValue(),'自由な本文');
    assert.equal(await otherDialog.locator('[data-files] li').count(),extras.length);
    assert.equal(await otherDialog.locator('[data-missing] li').count(),0);
    const refreshedPreview=other.waitForRequest(request=>request.url().includes('/api/pa-mail?surface=commercial')&&request.postDataJSON()?.action==='confirmation_draft_preview');
    await otherDialog.getByRole('button',{name:'送信内容を確認'}).click();
    const restored=(await refreshedPreview).postDataJSON().attachments;
    assert.deepEqual(restored.map(file=>file.filename),extras.map(file=>file.name));
    assert.deepEqual(restored.map(file=>Buffer.from(file.data,'base64url')),extras.map(file=>file.buffer),'Restored attachments must preserve actual bytes');
    await otherDialog.getByText('確認リンクは発行時に自動で入ります。').waitFor();
    assert.equal(deliveries,1,'Refreshing the preview must not send');
   }
   assert.deepEqual(errors,[]);await other.close();console.log('PAUI-136 two-tab formal preview prevents duplicate delivery: PASS');return;
  }
  if(process.env.PAUI132_AUTH_DENIED_SEND)adminDenied=true;
  await dialog.getByRole('button',{name:'確認した内容で送信する'}).click();
  if(process.env.PAUI132_AUTH_DENIED_SEND){
   await dialog.getByText('送信結果を確認できません。再送せず、この案件の配送履歴を確認してください。').waitFor();
   assert.equal(await dialog.getByRole('button',{name:'確認した内容で送信する'}).isDisabled(),true);
   assert.equal(deliveries,0);assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n,0);
   assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers')).rows[0].n,0);
   assert.deepEqual(errors,[]);console.log('PAUI-132 denied final send creates no offer or delivery: PASS');return;
  }
  if(process.env.PAUI133_ESTIMATE_UNKNOWN){
   await dialog.getByText('送信結果を確認できません。再送せず、この案件の配送履歴を確認してください。').waitFor({timeout:30000});
   assert.equal(deliveries,1);
   assert.equal((await f.db.query("select state from pa_commercial_outbox where job_kind='estimate'")).rows[0].state,'unknown');
   await page.reload();
   await page.getByText('送信結果を照合してから、正式受注確認を準備してください。',{exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:buttonName,exact:true}).count(),0,'Reopening cannot expose a resend action');
   assert.equal(deliveries,1,'Unknown delivery must not reach the provider again after reload');
   assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where job_kind='estimate'")).rows[0].n,1);
   assert.deepEqual(errors,[]);assert.equal(f.state.sendCount,0);
   console.log('PAUI-133 estimate UNKNOWN reload and no resend: PASS');return;
  }
  await dialog.getByText('送信済みです。履歴への反映を確認中です。').waitFor({timeout:30000});
  assert.equal(deliveries,1);assert.equal(actions.filter(x=>x===(estimateMode?'queue_estimate_draft_and_send':'issue_draft_confirmation_and_send')).length,1);
  const stored=(await f.db.query('select id,recipient,state from pa_commercial_outbox where job_kind=$1',[estimateMode?'estimate':'confirmation'])).rows;
  assert.equal(stored.length,1);assert.equal(stored[0].recipient,'changed@example.invalid');assert.equal(stored[0].state,'sent');
  await assert.rejects(service.dispatch({case_id:f.otherId,job_id:stored[0].id},f.actor),/outbox_not_found/u);
  assert.equal(deliveries,1,'A different case must not trigger another delivery');
  if(process.env.PAUI132_MANUAL_CASE){
   const manual=(await f.db.query('select email,submission_source,case_type from pa_inquiries where id=$1',[f.inquiryId])).rows[0];
   assert.deepEqual(manual,{email:null,submission_source:'manual',case_type:'PA_EVENT'});
   assert.equal((await f.db.query('select count(*)::int n from pa_gmail_thread_links where inquiry_id=$1',[f.inquiryId])).rows[0].n,0);
  }
  const saved=(await f.db.query('select filename,content from paui132_confirmation_attachments where inquiry_id=$1 order by position',[f.inquiryId])).rows;
  assert.deepEqual(saved.map(item=>item.filename),extras.map(file=>file.name));
  assert.deepEqual(saved.map(item=>Buffer.from(item.content).toString()),extras.map(file=>file.buffer.toString()));
  if(process.env.PAUI132_DESK){
   assert.equal(await page.evaluate(()=>window.fixtureRefreshes),0,'success message remains until user closes the composer');
   assert.equal(await dialog.isVisible(),true);
   await dialog.getByRole('button',{name:'閉じる'}).click();await dialog.waitFor({state:'detached'});
   await page.waitForFunction(()=>window.fixtureRefreshes===1);
  }
  if(process.env.PAUI133_ESTIMATE_REVISION){
   let previousOffer=null;
   if(process.env.PAUI132_REISSUE_BROWSER){
    await page.reload();await page.getByRole('button',{name:'正式受注確認へ進む',exact:true}).click();
    const firstFormal=page.getByRole('dialog',{name:'正式受注メールを作成'});
    await firstFormal.getByLabel('To',{exact:true}).fill('changed@example.invalid');
    await firstFormal.getByLabel('件名',{exact:true}).fill('初版の正式確認');await firstFormal.getByLabel('本文',{exact:true}).fill('初版原本をご確認ください');
    await firstFormal.locator('input[name=files]').setInputFiles(extras);
    await firstFormal.getByRole('button',{name:'送信内容を確認'}).click();await firstFormal.getByText('確認リンクは発行時に自動で入ります。').waitFor();
    await firstFormal.getByRole('checkbox').check();await firstFormal.getByRole('button',{name:'確認した内容で送信する'}).click();
    await firstFormal.getByText('送信済みです。履歴への反映を確認中です。').waitFor({timeout:30000});
    previousOffer=(await f.db.query("select o.id,o.snapshot_sha256,o.quote_pdf,x.secret_envelope from pa_contract_offers o join pa_commercial_outbox x on x.aggregate_id=o.id where x.job_kind='confirmation'",[])).rows[0];
    previousOffer.token=decryptSecret(previousOffer.secret_envelope).split('#')[1];assert.deepEqual(Buffer.from(previousOffer.quote_pdf),f.quote);
    await firstFormal.getByRole('button',{name:'閉じる'}).click();await firstFormal.waitFor({state:'detached'});await page.reload();
    await page.getByRole('button',{name:'確認を失効して見積を改訂',exact:true}).click();
    const revokeDialog=page.getByRole('dialog',{name:'正式受注確認の失効と見積改訂'});
    await revokeDialog.getByLabel('改訂理由').fill('合成の見積改訂');
    await revokeDialog.getByRole('button',{name:'確認を失効して改訂を開始',exact:true}).click();
    await page.waitForFunction(()=>window.fixtureRefreshes===1);
    await assert.rejects(f.contract.view(previousOffer.token),/invalid_link|revoked/i);
   }
   const revised=Buffer.concat([f.quote,Buffer.from('\n% synthetic revision 2\n')]);
   await page.reload();await page.getByRole('button',{name:'見積原本を登録（送信しない）',exact:true}).click();
   const registration=page.getByRole('dialog',{name:'見積原本を登録',exact:true});
   await registration.getByLabel('税込金額（円）').fill('110000');
   await registration.getByLabel('見積書PDF').setInputFiles({name:'偽装.pdf',mimeType:'text/html',buffer:Buffer.from('<script>parent.__estimateReviewExecuted=true</script>')});
   await registration.getByRole('button',{name:'原本を登録（メールは送信しない）'}).click();
   const fakeReview=page.getByRole('dialog',{name:'見積原本と金額の照合'}),fakeFrame=fakeReview.locator('iframe[title="登録する見積PDF原本"]');
   assert.equal(await fakeFrame.evaluate(async frame=>(await fetch(frame.src)).headers.get('content-type')),'application/pdf');
   await page.waitForTimeout(500);assert.equal(await page.evaluate(()=>Boolean(window.__estimateReviewExecuted)),false);
   await fakeReview.getByRole('button',{name:'キャンセル',exact:true}).click();
   assert.equal((await f.db.query('select count(*)::int n from pa_estimate_revisions where inquiry_id=$1',[f.inquiryId])).rows[0].n,1);
   await page.getByRole('button',{name:'見積原本を登録（送信しない）',exact:true}).click();
   await registration.getByLabel('税込金額（円）').fill('110000');
   await registration.getByLabel('見積書PDF').setInputFiles({name:'改訂見積.pdf',mimeType:'application/pdf',buffer:revised});
   await registration.getByRole('button',{name:'原本を登録（メールは送信しない）'}).click();
   const review=page.getByRole('dialog',{name:'見積原本と金額の照合'});
   await review.getByLabel('PDF原本と税込金額が一致することを確認しました').check();
   await review.getByRole('button',{name:'照合して登録する'}).click();
   await page.waitForFunction(()=>window.fixtureRefreshes===1);
   const versions=(await f.db.query('select e.revision_number,d.content from pa_estimate_revisions e join pa_commercial_documents d on d.id=e.document_id where e.inquiry_id=$1 order by e.revision_number',[f.inquiryId])).rows;
   assert.deepEqual(versions.map(x=>x.revision_number),[1,2]);
   assert.deepEqual(Buffer.from(versions[0].content),f.quote);assert.deepEqual(Buffer.from(versions[1].content),revised);
   expectedQuote=revised;await page.reload();
   await page.getByRole('button',{name:'見積書PDFを送る',exact:true}).click();
   await dialog.getByLabel('To',{exact:true}).fill('changed@example.invalid');await dialog.getByLabel('件名',{exact:true}).fill('改訂見積');await dialog.getByLabel('本文',{exact:true}).fill('改訂原本です');
   await dialog.locator('input[name=files]').setInputFiles(extras);
   await dialog.getByRole('button',{name:'送信内容を確認'}).click();await dialog.getByText('送信前の確認').waitFor();
   await dialog.getByRole('checkbox').check();await dialog.getByRole('button',{name:'確認した内容で送信する'}).click();
   await dialog.getByText('送信済みです。履歴への反映を確認中です。').waitFor();
   assert.equal(deliveries,process.env.PAUI132_REISSUE_BROWSER?3:2);assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where job_kind='estimate' and state='sent'",[])).rows[0].n,2);
   if(process.env.PAUI132_REVISED_FORMAL){
    await dialog.getByRole('button',{name:'閉じる'}).click();await dialog.waitFor({state:'detached'});await page.reload();
    await page.getByRole('button',{name:'正式受注確認へ進む',exact:true}).click();
    const formal=page.getByRole('dialog',{name:'正式受注メールを作成'});
    await formal.getByLabel('To',{exact:true}).fill('changed@example.invalid');
    await formal.getByLabel('件名',{exact:true}).fill('改訂見積の正式確認');await formal.getByLabel('本文',{exact:true}).fill('改訂原本をご確認ください');
    await formal.locator('input[name=files]').setInputFiles(extras);
    await formal.getByRole('button',{name:'送信内容を確認'}).click();await formal.getByText('確認リンクは発行時に自動で入ります。').waitFor();
    await formal.getByRole('checkbox').check();await formal.getByRole('button',{name:'確認した内容で送信する'}).click();
    await formal.getByText('送信済みです。履歴への反映を確認中です。').waitFor({timeout:30000});
    assert.equal(deliveries,process.env.PAUI132_REISSUE_BROWSER?4:3);
    const offers=(await f.db.query("select o.id,o.snapshot_sha256,o.quote_pdf,x.secret_envelope from pa_contract_offers o join pa_commercial_outbox x on x.aggregate_id=o.id where x.job_kind='confirmation' order by o.issued_at",[])).rows;
    const offer=offers.at(-1);
    assert.deepEqual(Buffer.from(offer.quote_pdf),revised);
    if(previousOffer){assert.equal(offers.length,2);assert.notEqual(offer.id,previousOffer.id);assert.deepEqual(Buffer.from(offers[0].quote_pdf),f.quote);
      await assert.rejects(f.contract.accept({token:previousOffer.token,offer_id:previousOffer.id,snapshot_sha256:previousOffer.snapshot_sha256,confirmer_name:'合成確認者',agree:true}),/invalid_link|revoked/i);}
    const token=decryptSecret(offer.secret_envelope).split('#')[1];
    const customer=await browser.newPage({viewport:{width:390,height:900}});customer.on('pageerror',error=>errors.push(error.message));
    await customer.goto(base+'/pa-contract.html#'+token);await customer.locator('#page').waitFor({state:'visible'});
    assert.equal(await customer.locator('#submit').isDisabled(),true);
    await customer.locator('#confirmer').fill('');await customer.locator('#agree').check();assert.equal(await customer.locator('#submit').isDisabled(),true);
    await customer.locator('#confirmer').fill('合成確認者');await customer.locator('#submit').click();
    await customer.locator('#final-dialog').waitFor({state:'visible'});
    assert.equal((await f.db.query('select count(*)::int n from pa_contracts where id=$1',[offer.id])).rows[0].n,0);
    await customer.keyboard.press('Escape');await customer.locator('#final-dialog').waitFor({state:'hidden'});
    assert.equal((await f.db.query('select count(*)::int n from pa_contracts where id=$1',[offer.id])).rows[0].n,0);
    await customer.locator('#submit').click();await customer.locator('#final-dialog').waitFor({state:'visible'});
    // Exercise a rapid second customer action before the first request resolves.
    await customer.locator('#dialog-accept').evaluate(button=>{button.click();button.click();});
    await customer.locator('#accepted').waitFor({state:'visible'});
    const quoteDownloadPromise=customer.waitForEvent('download');await customer.locator('#save-accepted-quote').click();
    const downloadedQuote=await quoteDownloadPromise;assert.deepEqual(fs.readFileSync(await downloadedQuote.path()),revised);
    const receiptDownloadPromise=customer.waitForEvent('download');await customer.locator('#save-receipt').click();
    const downloadedReceipt=await receiptDownloadPromise;const downloadedReceiptBytes=fs.readFileSync(await downloadedReceipt.path());await customer.close();
    assert.equal((await f.db.query('select count(*)::int n from pa_contracts where id=$1',[offer.id])).rows[0].n,1);
    assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where aggregate_id=$1 and job_kind='accept_receipt'",[offer.id])).rows[0].n,1,'rapid acceptance must create one receipt job');
    const acceptedBefore=(await f.db.query('select * from pa_contracts where id=$1',[offer.id])).rows[0];
    await assert.rejects(service.confirmationDraftPreview({case_id:f.inquiryId,recipient:'changed@example.invalid',subject:'変更',body:'変更',attachments:[]},f.actor),/contract_already_accepted/u);
    await assert.rejects(service.revoke({case_id:f.inquiryId,offer_id:offer.id,operation_id:require('node:crypto').randomUUID(),reason:'合成の変更要求'},f.actor),/accepted_contract_immutable/u);
    assert.deepEqual((await f.db.query('select * from pa_contracts where id=$1',[offer.id])).rows[0],acceptedBefore);
    assert.equal((await f.db.query("select recipient from pa_commercial_outbox where aggregate_id=$1 and job_kind='accept_receipt'",[offer.id])).rows[0].recipient,'changed@example.invalid');
    const {PDFDocument,PDFArray,decodePDFRawStream}=require('pdf-lib');
    const receipt=await f.contract.ensureReceipt(f.inquiryId,offer.id), receiptPdf=await PDFDocument.load(receipt.bytes), quotePdf=await PDFDocument.load(revised);
    assert.deepEqual(downloadedReceiptBytes,receipt.bytes);
    assert.equal(receiptPdf.getPageCount(),2+quotePdf.getPageCount());
    const contents=(doc,p)=>{const content=p.node.Contents(),refs=content instanceof PDFArray?content.asArray():[content];return refs.map(ref=>Buffer.from(decodePDFRawStream(doc.context.lookup(ref)).decode()).toString('hex'));};
    for(let i=0;i<quotePdf.getPageCount();i++)assert.deepEqual(contents(receiptPdf,receiptPdf.getPage(i+2)),contents(quotePdf,quotePdf.getPage(i)));
    console.log('PAUI-132 revised quote browser to formal acceptance and receipt: PASS');
   }
   console.log('PAUI-133 estimate revision and both delivery originals: PASS');
  }
  assert.deepEqual(errors,[]);assert.equal(f.state.sendCount,process.env.PAUI132_REVISED_FORMAL?1:0);
  console.log('PAUI-132 browser to isolated delivery: PASS');
 }finally{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));await f?.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
