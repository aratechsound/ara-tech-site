'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE);
const root=path.resolve(__dirname,'../..');
async function main(){
 const server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  if(pathname==='/'){res.writeHead(200,{'content-type':'text/html; charset=utf-8'});return res.end(`<!doctype html><button id="open">開く</button><script type="module">
import {openConfirmationComposer,openCommercialComposer} from '/js/pa-confirmation-composer.mjs';
window.calls=[];const c={id:'11111111-1111-4111-8111-111111111111',email:'a@example.invalid',event_name:'案件'};
window.context={case:c,getCurrentCase:()=>c,refreshCommercial:async()=>{}};
document.querySelector('#open').onclick=()=>openConfirmationComposer({context,estimate:{revision_number:2,original_filename:'見積.pdf'},
preview:async p=>{calls.push({action:'preview',p});return {recipient:p.recipient,subject:p.subject,body:p.body+'\\n確認ページ：発行時に正式URLが入ります',fingerprint:'a'.repeat(64),estimate:{revision_number:2,amount_minor:110000,original_filename:'見積.pdf'},terms:{cancellation_terms:'取消条件',payment_terms:'支払条件'},attachments:[{filename:'見積.pdf',size:100},...p.attachments]};},
send:async p=>{calls.push({action:'send',p});return {state:'sent',readback_pending:true};}});
window.openEstimate=()=>openCommercialComposer({purpose:'estimate',context,estimate:{revision_number:2,original_filename:'見積.pdf'},
preview:async p=>({recipient:p.recipient,subject:p.subject,body:p.body,fingerprint:'b'.repeat(64),estimate:{revision_number:2,amount_minor:110000,original_filename:'見積.pdf'},attachments:[{filename:'見積.pdf',size:100},...p.attachments]}),
send:async p=>{calls.push({action:'estimate_send',p});return {state:'sent'};}});
</script>`);}
  const file=path.resolve(root,'.'+decodeURIComponent(pathname));if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
  res.writeHead(200,{'content-type':'text/javascript; charset=utf-8'});fs.createReadStream(file).pipe(res);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;
 try{
  browser=await chromium.launch({headless:true,executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
  const page=await browser.newPage({viewport:{width:390,height:900}});await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.locator('#open').click();
  const dialog=page.getByRole('dialog',{name:'正式受注メールを作成'});
  await dialog.getByLabel('To',{exact:true}).fill('b@example.invalid');await dialog.getByLabel('件名',{exact:true}).fill('新しい件名');await dialog.getByLabel('本文',{exact:true}).fill('自由本文');
  await dialog.locator('input[name=files]').setInputFiles(Array.from({length:11},(_,i)=>({name:`資料${i}.txt`,mimeType:'text/plain',buffer:Buffer.from(String(i))})));
  await dialog.getByRole('button',{name:'資料3.txtを削除'}).click();
  await dialog.getByRole('button',{name:'送信内容を確認'}).click();
  assert.match(await dialog.innerText(),/b@example\.invalid/u);assert.match(await dialog.innerText(),/見積.pdf/u);assert.match(await dialog.innerText(),/確認ページ/u);
  assert.equal(await dialog.locator('[data-review-files] li').count(),11);
  await dialog.getByRole('button',{name:'編集に戻る'}).click();assert.equal(await dialog.getByLabel('本文',{exact:true}).inputValue(),'自由本文');
  await dialog.getByLabel('本文',{exact:true}).fill('編集後');await dialog.getByRole('button',{name:'送信内容を確認'}).click();
  const send=dialog.getByRole('button',{name:'確認した内容で送信する'});assert.equal(await send.isDisabled(),true);
  await dialog.getByRole('checkbox').check();await send.click();await page.getByText('送信済みです。履歴への反映を確認中です。').waitFor();
  const calls=await page.evaluate(()=>window.calls);assert.equal(calls.filter(x=>x.action==='send').length,1);
  assert.equal(calls.at(-1).p.body,'編集後');assert.equal(calls.at(-1).p.attachments.length,10);
  await dialog.getByRole('button',{name:'閉じる'}).click();await page.evaluate(()=>window.openEstimate());
  const estimate=page.getByRole('dialog',{name:'見積メールを作成'});
  await estimate.getByLabel('To',{exact:true}).fill('other@example.invalid');
  await estimate.getByLabel('件名',{exact:true}).fill('見積のみ');await estimate.getByLabel('本文',{exact:true}).fill('見積をご確認ください');
  await estimate.getByRole('button',{name:'送信内容を確認'}).click();
  assert.doesNotMatch(await estimate.innerText(),/確認リンクは発行時/u);
  await estimate.getByRole('checkbox',{name:'宛先・件名・本文・添付・見積を確認しました'}).check();
  await estimate.getByRole('button',{name:'確認した内容で送信する'}).click();
  assert.equal((await page.evaluate(()=>window.calls)).at(-1).action,'estimate_send');
  console.log('PAUI-132 composer: PASS');
 }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
