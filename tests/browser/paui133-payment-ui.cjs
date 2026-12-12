'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');const root=path.resolve(__dirname,'../..');
async function main(){
 const server=http.createServer((req,res)=>{const name=new URL(req.url,'http://localhost').pathname;
  if(name==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return res.end(`<!doctype html><main id="billing"></main><script type="module">
import{renderDeskBillingActions}from'/js/pa-commercial-admin.js';
const id='11111111-1111-4111-8111-111111111111',est='22222222-2222-4222-8222-222222222222',doc='33333333-3333-4333-8333-333333333333';
const snapshot={case_status:'reviewing',can_reopen_paid_case:true,state:{inquiry_id:id,revision:8,current_estimate_revision_id:est},estimates:[{id:est,document_id:doc,revision_number:1,amount_minor:110000}],documents:[{id:doc,original_filename:'見積.pdf'}],billings:[{id:'44444444-4444-4444-8444-444444444444',billing_number:1,state:'open',due_date:'2026-12-20',customer_planned_payment_on:'2026-12-15',due_basis:{evidence:'既存合意'}}],payments:[{id:'old-payment',payment_date:'2026-12-01',payment_method:'cash',amount_minor:50000,confirmed_at:'2026-12-01T00:00:00Z',confirmation_memo:'旧記録の根拠'},{id:'old-payment-2',payment_date:'2026-12-02',payment_method:'bank_transfer',amount_minor:20000,confirmed_at:'2026-12-02T00:00:00Z',confirmation_memo:'二件目の旧記録'}],adjustments:[{payment_id:'old-payment',delta_minor:-1000,adjusted_at:'2026-12-02T00:00:00Z',reason:'旧訂正の理由'},{payment_id:'missing-payment',delta_minor:-2500,adjusted_at:'2026-12-03T00:00:00Z',reason:'原記録未取得の合成訂正根拠'}]};
window.basis=location.search==='?masked'?{document_id:doc,source_id:est,source_kind:'estimate',amount_minor:110000,revision:1,status:'review'}:null;window.events=location.search==='?masked'?[{event_kind:'confirmed',created_at:'2026-12-03T00:00:00Z',reason:'合成の入金確認理由'}]:[];window.calls=[];window.fetch=async(url,opts)=>{const p=JSON.parse(opts.body);calls.push(p);if(p.action==='document')return new Response('%PDF-fixture',{status:200,headers:{'content-type':'application/pdf'}});
if(p.action==='payment_basis_snapshot')return new Response(JSON.stringify({ok:true,result:{basis,events}}));
if(p.action==='select_payment_basis'){basis={source_id:est,source_kind:'estimate',document_id:doc,amount_minor:110000,revision:1,status:'unconfirmed'};}
if(p.action==='confirm_payment_basis'){basis={...basis,revision:2,status:'confirmed'};}
if(p.action==='cancel_payment_confirmation'){basis={...basis,revision:3,status:'unconfirmed'};}
return new Response(JSON.stringify({ok:true,result:{}}));};
const c={id},controller=new AbortController(),ctx={case:c,signal:controller.signal,getCurrentCase:()=>c,getAccessToken:async()=> 'fixture',readSnapshot:async()=>snapshot};if(location.search==='?masked')ctx.privacy={text:()=> '非表示',money:()=> '非表示'};ctx.refreshCommercial=async()=>renderDeskBillingActions(document.querySelector('#billing'),ctx);await ctx.refreshCommercial();</script>`);}
  const file=path.resolve(root,'.'+decodeURIComponent(name));if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});fs.createReadStream(file).pipe(res);
 });
 await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser;
 try{browser=await chromium.launch({headless:true,...(process.platform==='win32'?{executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'}:{})});const page=await browser.newPage({viewport:{width:390,height:900}}),errors=[];page.on('pageerror',e=>errors.push(e.message));await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const billing=page.locator('#billing');await billing.getByText('支払い基準は未設定・既存入金記録を要確認').waitFor();
  await billing.getByText('既存の入金原記録と訂正を確認').click();await billing.getByText('旧記録の根拠').waitFor();await billing.getByText('二件目の旧記録').waitFor();await billing.getByText('旧訂正の理由').waitFor();await billing.getByText('原記録未取得の合成訂正根拠').waitFor();await billing.getByText('対応する入金原記録を取得できない訂正があります。履歴を確認してください。').waitFor();
  assert.equal(await billing.getByText('入金原記録：',{exact:true}).count(),2,'Both prior payment records remain visible');
  await billing.getByText('既存請求書の期限・予定日').click();await billing.getByText('既存合意').waitFor();
  await billing.getByRole('button',{name:'請求 #1の期限・予定日を変更'}).click();let due=page.getByRole('dialog',{name:'支払期限・予定日の変更'});
  assert.equal(await due.getByLabel('合意した支払期限（未確定の場合は空欄）').inputValue(),'2026-12-20');
  assert.equal(await due.getByLabel('先方から連絡された支払予定日').inputValue(),'2026-12-15');
  await due.getByLabel('変更理由（必須）').fill('合成の変更理由');await due.getByLabel('合意または先方連絡の根拠（必須）').fill('合成の確認根拠');
  await due.getByRole('button',{name:'根拠を確認して変更'}).click();
  await page.waitForFunction(()=>window.calls.some(x=>x.action==='change_billing_payment_dates'));
  const dueCall=await page.evaluate(()=>window.calls.find(x=>x.action==='change_billing_payment_dates'));
  assert.equal(dueCall.due_date,'2026-12-20');assert.equal(dueCall.customer_planned_payment_on,'2026-12-15');assert.equal(dueCall.expected_revision,8);
  await billing.getByRole('button',{name:'見積 第1版を支払い基準にする'}).click();let dialog=page.getByRole('dialog',{name:'支払い基準を確認'});
  await dialog.getByLabel('原本と総額を確認し、この書類を支払い確認に使います（必須）').check();await dialog.getByRole('button',{name:'この書類を基準にする'}).click();
  await billing.getByRole('button',{name:'入金を確認'}).click();dialog=page.getByRole('dialog',{name:'入金を確認'});
  assert.match(await dialog.innerText(),/110,000/u);await dialog.getByLabel('受領方法（必須）').selectOption('cash');
  await dialog.getByLabel('この総額を実際に受け取ったことを確認しました（必須）').check();await dialog.getByRole('button',{name:'確認を記録する'}).click();
  await billing.getByText(/入金確認済み/u).waitFor();await billing.getByRole('button',{name:'入金確認を取り消す'}).click();dialog=page.getByRole('dialog',{name:'入金確認の取消'});
  await dialog.getByLabel('取消理由（必須）').fill('合成の誤確認');await dialog.getByRole('button',{name:'理由を記録して取り消す'}).click();
  await billing.getByText(/未確認/u).waitFor();const calls=await page.evaluate(()=>window.calls);
  assert.deepEqual(calls.filter(x=>['select_payment_basis','confirm_payment_basis','cancel_payment_confirmation'].includes(x.action)).map(x=>x.action),['select_payment_basis','confirm_payment_basis','cancel_payment_confirmation']);
  assert.equal(calls.find(x=>x.action==='confirm_payment_basis').payment_date,null);const masked=await browser.newPage();await masked.goto(`http://127.0.0.1:${server.address().port}/?masked`);await masked.getByText('既存の入金原記録と訂正を確認').click();await masked.getByText('支払い確認の履歴').click();await masked.getByText('対応する入金原記録を取得できない訂正があります。履歴を確認してください。').waitFor();assert.equal(await masked.getByText('原記録未取得の合成訂正根拠').count(),0);assert.equal(await masked.getByText('合成の入金確認理由').count(),0);assert.equal(await masked.getByText('見積.pdf').count(),0);assert(!((await masked.locator('#billing').innerText()).includes('2,500')));assert((await masked.locator('#billing').innerText()).includes('非表示'));await masked.close();assert.deepEqual(errors,[]);console.log('PAUI-133 payment UI: PASS');
 }finally{await browser?.close();await new Promise(r=>server.close(r));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
