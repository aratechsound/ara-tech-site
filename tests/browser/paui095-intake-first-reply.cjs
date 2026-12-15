const assert = require('node:assert/strict');
async function waitForAsync(check,label){const deadline=Date.now()+30000;while(Date.now()<deadline){if(await check())return;await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out waiting for '+label);}
const { randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');
const { PDFDocument } = require('pdf-lib');
const { createFixture } = require('../helpers/ara-case-fixture.cjs');
const { caseTransport, installCommercialMigrations } = require('../validate-ara-paui095-intake-commercial.cjs');
const publicIntake = require('../../api/pa-inquiry.js');
const paMail = require('../../api/pa-mail.js');
const paGmail = require('../../api/pa-gmail.js');
const scheduleResponse = require('../../api/pa-schedule-response.js');
const { normalizeMessage } = require('../../api/_pa-gmail.cjs');
const { decodedParameter } = require('../../api/_pa-filename.cjs');
const { createReadHandler } = require('../../api/_pa-workspace-read.cjs');
const { createProvider } = require('../../api/_pa-workspace-gmail.cjs');
const { verifyIntakeThreadReply } = require('./paui098-thread-reply.cjs');
const { createHandler: createCommercialHandler } = require('../../api/_pa-commercial-handler.cjs');
const { createHandler: createContractHandler } = require('../../api/pa-contract.js');
const { createService: createCommercialService, decryptSecret } = require('../../api/_pa-commercial.cjs');
const { createService: createContractService } = require('../../api/_pa-contract.cjs');
const { sha } = require('../../api/_pa-contract-pdf.cjs');

const root = path.resolve(__dirname, '../..');
const email = 'public-customer@example.invalid';
const intakeReplyWidth = Number(process.argv.find(arg=>arg.startsWith('--paui098='))?.split('=')[1]||0);
const intakeHistoryWidth = Number(process.argv.find(arg=>arg.startsWith('--paui114='))?.split('=')[1]||0);
const scale200=process.argv.includes('--paui114-scale200');
const separateIntake=process.argv.includes('--paui134-separate-intake');
const requesterIntake=process.argv.includes('--paui132-requester-intake');
const requesterPayer=process.argv.includes('--paui132-requester-payer');
const intakeFormWidth = Number(process.argv.find(arg=>arg.startsWith('--paui114-form='))?.split('=')[1]||(scale200?720:0));
const intakeDraftWidth = Number(process.argv.find(arg=>arg.startsWith('--paui114-draft='))?.split('=')[1]||0);
const readonlyToken = 'fixture-admin-workspace-proof';
const eventName = 'ブラウザ総合検証の合成イベント';
const replyBody = 'お問い合わせありがとうございます。会場について確認します。';
const incomingBody = 'ご返信ありがとうございます。見積書をお願いします。';
const longInquiry = '第1段落。日本語の住所と依頼内容を説明します。\n\n'+
  '非常に長い催事の準備とご相談。'.repeat(46)+'\n\n末尾を確認します。';
const longVenueAddress='広島県架空市検証地区中央公園運営管理棟'.repeat(7)+'末尾';
const longOrganization='架空地域文化芸術企画運営協議会'.repeat(9)+'末尾';
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json'
};

function jsonAdapter(response) {
  response.status = code => { response.statusCode = code; return response; };
  response.json = data => {
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    return response.end(JSON.stringify(data));
  };
  return response;
}

async function fillIntake(page) {
  for (const [id, value] of Object.entries({
    'event-name': eventName, 'event-date': '2026-11-01',
    'venue-name': '隔離検証会場', 'venue-address': scale200?longVenueAddress:'隔離検証住所',
    'event-overview': intakeFormWidth ? longInquiry : '公開フォームから登録する隔離試験です。',
    'organizer-name': scale200?longOrganization:'検証担当者', 'organizer-email': email, 'organizer-phone': '0000000000'
  })) await page.locator('#' + id).fill(value);
  await page.locator('#time-undecided').check();
  await page.locator('#attendance').selectOption('21〜50名');
  await page.locator('#requester-relation').selectOption(separateIntake||requesterIntake||requesterPayer?'その他':'主催者本人');
  for (const [name, value] of Object.entries({
    venue_type: '屋内', event_status: '検討中', requested_services: 'PA・音響',
    organizer_type: scale200||separateIntake?'団体・事業者':'個人', requester_authority: 'ある', contact_source: separateIntake?'other':requesterIntake?'requester':'organizer',
    preferred_contact_method: 'メール', payer_source: separateIntake?'other':requesterIntake?'organizer':requesterPayer?'requester':'contact'
  })) await page.locator(`[name="${name}"][value="${value}"]`).check();
  if(scale200||separateIntake)await page.locator('#organizer-representative').fill('検証代表者');
  if(separateIntake)for(const [id,value] of Object.entries({
    'requester-relation-other':'委託担当','requester-name':'検証依頼者','requester-organization':'検証委託先',
    'contact-name':'検証連絡担当','contact-email':email,'contact-phone':'0000000001',
    'invoice-name':'請求名義','payer-name':'検証支払担当','payer-organization':'検証請求先',
    'payer-email':'payer@example.invalid','payer-phone':'0000000002'
  }))await page.locator('#'+id).fill(value);
  if(requesterIntake)for(const [id,value] of Object.entries({
    'requester-relation-other':'合成代理','requester-name':'合成依頼者','requester-organization':'合成委託先',
    'contact-email':email,'contact-phone':'0000000001'
  }))await page.locator('#'+id).fill(value);
  if(requesterPayer)for(const [id,value] of Object.entries({
    'requester-relation-other':'合成代理','requester-name':'合成依頼者','requester-organization':'合成委託先'
  }))await page.locator('#'+id).fill(value);
  await page.locator('#confirmation-consent').check();
  await page.getByRole('button', { name: '入力内容を確認する' }).click();
}

async function reviewPdf(page, name, bytes, filename) {
  await page.getByRole('button', { name: name + 'PDFを送る', exact: true }).click();
  const draft = page.getByRole('dialog', { name: name + 'の送付', exact: true });
  await draft.getByRole('button', { name: '金額を表示・入力' }).click();
  await draft.getByLabel('税込金額（円）').fill('110000');
  await draft.locator('input[type=file]').setInputFiles({ name: filename, mimeType: 'application/pdf', buffer: bytes });
  if (name === '請求書') await draft.getByLabel('合意した支払期限（未確定の場合は空欄）').fill('2026-11-30');
  await draft.getByRole('button', { name: '送信内容を確認' }).click();
  const review = page.getByRole('dialog', { name: name + 'の送付内容', exact: true });
  await review.getByText(filename).waitFor();
  const send = review.getByRole('button', { name: name + 'を送信する', exact: true });
  assert.equal(await send.isDisabled(), true);
  await review.getByRole('button', { name: '本文・金額を表示' }).click();
  assert.equal(await review.locator('iframe').getAttribute('sandbox'), '');
  assert.equal(await send.isEnabled(), true);
  await send.click();
}

function sentPdf(mime) {
  const section = mime.split(/Content-Type: application\/pdf/iu)[1];
  assert(section, 'simulated message has a PDF MIME part');
  const data = section.split(/\r?\n\r?\n/u)[1].split(/\r?\n--/u)[0];
  return Buffer.from(data.replace(/\s/gu, ''), 'base64');
}

async function runCommerce133({page,browser,origin,inquiry,rows,sent,separateInvoice,armDelayedReads}){
  const caseId=inquiry.id,pdf=await PDFDocument.create();pdf.addPage().drawText('Synthetic quote JPY 110,000');
  const evidenceDir=process.env.PAUI163_EVIDENCE_DIR;
  const capture=async(name,locator)=>{
    if(!evidenceDir)return;
    if(locator)await locator.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(evidenceDir,name+'.png')});
  };
  const destination=process.argv.includes('--paui134-changed-to')?'alternate-customer@example.invalid':email;
  const quote=Buffer.from(await pdf.save()),before=sent.length;
  await page.getByRole('button',{name:'見積・正式受注',exact:true}).click();
  await page.getByLabel('契約区分').selectOption('PA_EVENT');
  await page.getByRole('button',{name:'見積を選ぶ',exact:true}).click();
  const composer=page.locator('.pa-order-editor');
  await composer.getByLabel('見積PDF原本').setInputFiles({name:'隔離見積書 日本語.pdf',mimeType:'application/pdf',buffer:quote});
  await composer.locator('[data-amount-status]').getByText(/金額を一つに特定できません/u).waitFor();
  await composer.getByLabel('税込見積金額（円）').fill('110000');
  await composer.getByRole('button',{name:'見積原本を登録'}).click();
  await composer.getByText('見積原本を登録しました。メールの編集を続けてください。').waitFor();
  await page.locator('.pa-order-original canvas').waitFor();
  await capture('isolated-order-normal',page.getByRole('button',{name:'正式受注確認書を確認',exact:true}));
  const zoom=page.locator('.pa-order-original').getByRole('button',{name:'原本を拡大'});
  await zoom.click();
  const enlarged=page.getByRole('dialog',{name:'今回の見積原本'});
  await enlarged.locator('canvas').waitFor();
  await enlarged.getByRole('button',{name:'閉じる'}).click();
  assert.equal(await zoom.evaluate(node=>node===document.activeElement),true);
  const direct=page.getByRole('button',{name:'正式受注確認書を確認',exact:true});
  const documentDialog=page.getByRole('dialog',{name:'正式受注確認書（確認用）'});
  await direct.click();
  await documentDialog.locator('[data-order-receipt] canvas').nth(3).waitFor();
  const receiptPages=await documentDialog.locator('[data-order-receipt] canvas').all();
  assert.equal(receiptPages.length,4,'V4.2 sample has a summary, two terms pages and the original estimate');
  const widthOfReceipt=(await receiptPages[0].boundingBox()).width;
  if(page.viewportSize().width>=1200)assert(widthOfReceipt>=600,'conditions readable directly on desktop');
    const initialViewport=page.viewportSize();
    for(const viewport of [{width:390,height:844},initialViewport]){
      await page.setViewportSize(viewport);
      for(const receiptPage of receiptPages){
        assert(await receiptPage.evaluate(canvas=>{
          const {width,height}=canvas.getBoundingClientRect();
          return width>0 && width<=window.innerWidth && Math.abs(height-width*canvas.height/canvas.width)<1;
        }),'each confirmation page keeps its own PDF aspect ratio after resizing');
      }
    }
    assert(Math.abs((await receiptPages[0].boundingBox()).width-widthOfReceipt)<1,'receipt width restored');
  for(const receiptPage of receiptPages.slice(0,-1)){
    assert(await receiptPage.evaluate(canvas=>{
      const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      return pixels.some((value,index)=>index%4!==3&&value<160);
    }),'the conditions page contains visible printed content');
  }
  assert.equal(await documentDialog.getByRole('button',{name:'確認した内容で送信する'}).isVisible(),false);
  await documentDialog.getByRole('button',{name:'閉じる',exact:true}).click();
  // Native dialog.close() queues the close event that restores focus.
  await page.waitForFunction(trigger=>document.activeElement===trigger,await direct.elementHandle());
  assert.equal(await direct.evaluate(node=>document.activeElement===node),true);
  if(process.argv.includes('--paui132-history-check')){
    const blankPdf=await PDFDocument.create();
    blankPdf.addPage();
    blankPdf.addPage();
    blankPdf.addPage().drawText('Synthetic estimate');
    const blank=Buffer.from(await blankPdf.save());
    await page.route('**/api/pa-mail?**',async route=>{
      if(new URL(route.request().url()).searchParams.get('view')==='draft-receipt')
        await route.fulfill({contentType:'application/pdf',body:blank});
      else await route.fallback();
    });
    await direct.click();
    const retry=documentDialog.getByRole('button',{name:'PDFの表示を再試行'});
    await retry.waitFor();
    assert.equal(await documentDialog.locator('[data-order-receipt] canvas').count(),0);
    await capture('isolated-blank-result',retry);
    await page.unroute('**/api/pa-mail?**');
    await documentDialog.getByRole('button',{name:'閉じる',exact:true}).click();
  }
  const width=page.viewportSize().width;
  assert.equal(await composer.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true,`editor at ${width}px`);
  if(process.argv.includes('--paui132-history-check')){
    await page.setViewportSize({width:390,height:844});
    assert.equal(await composer.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true,'editor at 390px');
    await page.locator('.pa-order-original canvas').scrollIntoViewIfNeeded();
    assert.equal(await page.locator('.pa-order-original canvas').evaluate(node=>node.getBoundingClientRect().width<=innerWidth),true);
    const documentResponse=page.waitForResponse(response=>response.url().includes('view=draft-document')&&response.ok());
    await direct.click();
    const documentVersion=(await (await documentResponse).json()).result.fingerprint;
    await documentDialog.locator('[data-order-receipt] canvas').nth(3).waitFor();
    const readOnly=await page.context().newPage();
    try{
      await readOnly.setViewportSize({width:390,height:844});
      const commercialWrites=[];
      readOnly.on('request',request=>{if(request.method()==='POST'&&request.url().includes('/api/'))commercialWrites.push(request.url());});
      await readOnly.goto(origin+'/pa-admin.html?case='+caseId+'&tab=formal&mail-view=readonly&order-review=1');
      await readOnly.getByRole('button',{name:'正式受注確認書を確認',exact:true}).waitFor();
      await readOnly.getByLabel('契約区分').selectOption('PA_EVENT');
      const originalCard=readOnly.locator('.pa-order-original');
      await originalCard.locator('canvas').waitFor();
      assert(!/110,000|税込/u.test(await originalCard.innerText()));
      const thumbnail=await originalCard.locator('canvas').boundingBox();
      assert(thumbnail.height<=400);
      assert(thumbnail.y>=0&&thumbnail.y+thumbnail.height<=readOnly.viewportSize().height,'whole original in initial mobile order view');
      const atTop=await readOnly.getByRole('button',{name:'正式受注確認書を確認',exact:true}).boundingBox();
      assert(atTop.y>=0&&atTop.y+atTop.height<=readOnly.viewportSize().height);
      const readback=readOnly.waitForResponse(response=>response.url().includes('view=draft-document')&&response.ok());
      await readOnly.getByRole('button',{name:'正式受注確認書を確認',exact:true}).click();
      assert.equal((await (await readback).json()).result.fingerprint,documentVersion);
      await readOnly.locator('[data-order-receipt] canvas').nth(3).waitFor();
      await readOnly.getByRole('dialog',{name:'正式受注確認書（確認用）'}).getByRole('button',{name:'閉じる',exact:true}).click();
      await readOnly.getByRole('button',{name:'正式受注メールを確認',exact:true}).click();
      const audit=readOnly.locator('.pa-order-editor');
      const auditReview=readOnly.getByRole('dialog',{name:'送信前の確認',exact:true});
      await audit.getByRole('button',{name:'送信内容を確認'}).click();
      await auditReview.frameLocator('[data-order-email]').locator('a[href="#formal-order-customer-preview"]').waitFor();
      assert.match(await auditReview.frameLocator('[data-order-email]').locator('body').innerText(),/見積書と正式受注確認書の内容をご確認ください。/u);
      assert.equal(await auditReview.getByRole('button',{name:'確認した内容で送信する'}).isVisible(),false);
      assert.deepEqual(commercialWrites,[]);
    }finally{await readOnly.close();}
    await page.setViewportSize({width,height:900});
    await documentDialog.getByRole('button',{name:'閉じる',exact:true}).click();
  }
  assert.equal(sent.length,before);
  await composer.getByLabel('To',{exact:true}).fill(destination);
  await composer.getByLabel('件名',{exact:true}).fill('隔離正式受注');
  await composer.getByLabel('本文',{exact:true}).fill('隔離試験の正式受注内容');
  await composer.locator('input[name=files]').setInputFiles(process.argv.includes('--paui132-history-check')?[{name:'追加資料.txt',mimeType:'text/plain',buffer:Buffer.from('fixture reference')},{name:'追加資料.txt',mimeType:'text/plain',buffer:Buffer.from('second distinct content')},
    {name:'試験表.xlsx',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',buffer:fs.readFileSync(path.join(root,'tests/fixtures/paui134/fixture.xlsx'))},
    {name:'試験文書.docx',mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',buffer:fs.readFileSync(path.join(root,'tests/fixtures/paui134/fixture.docx'))},
    {name:'試験表.csv',mimeType:'text/csv',buffer:Buffer.from('a,b\r\n1,2\r\n')},
    {name:'試験画像.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgqP8PAAIBAX+15rfNAAAAAElFTkSuQmCC','base64')}]:{name:'追加資料.txt',mimeType:'text/plain',buffer:Buffer.from('fixture reference')});
  const attachmentList=composer.locator('[data-files]');
  const extraName='監査用の追加資料.txt';
  await composer.locator('input[name=files]').setInputFiles({name:extraName,mimeType:'text/plain',buffer:Buffer.from('remove this extra attachment')});
  const extraFile=attachmentList.locator('li').filter({hasText:extraName});
  await extraFile.getByRole('button',{name:extraName+'を削除'}).click();
  assert.equal(await extraFile.count(),0);
  const noteSample='搬入 <A&B>\n回収 第二受付\n操作 主催者';
  if(process.argv.includes('--paui132-history-check')){
    await page.locator('.pa-order-notes summary').click();
    const notes=page.getByRole('textbox',{name:'特記事項',exact:true});
    assert.equal(await notes.inputValue(),'');
    await notes.fill(noteSample);
    assert.equal(await composer.getByLabel('本文',{exact:true}).inputValue(),'隔離試験の正式受注内容');
    assert.equal(await attachmentList.locator('li').count(),6);
  }
  await capture('isolated-mail-attachments',composer.getByRole('button',{name:'送信内容を確認'}));
  await composer.getByRole('button',{name:'送信内容を確認'}).click();
  await composer.getByLabel(/原本を確認し、登録済みの税込/u).check();
  await composer.getByRole('button',{name:'送信内容を確認'}).click();
  const fullReview=page.getByRole('dialog',{name:'送信前の確認',exact:true});
  await fullReview.waitFor();
  const emailContent=fullReview.frameLocator('[data-order-email]');
  await emailContent.getByText('隔離試験の正式受注内容',{exact:true}).waitFor();
  assert.match(await fullReview.locator('[data-order-email]').getAttribute('srcdoc'),/ara-tech-line-official-qr\.png/u);
  await emailContent.locator('a[href="#formal-order-customer-preview"]').click();
  const customerPreview=fullReview.frameLocator('[data-order-customer]');
  await customerPreview.locator('#agree:disabled').waitFor({state:'visible'});
  await customerPreview.locator('#conditions').getByText('対象見積書記載の業務',{exact:true}).waitFor();
  assert.equal(await customerPreview.locator('#submit').isDisabled(),true);
  if(process.argv.includes('--paui132-history-check')){
    assert.equal(await customerPreview.locator('#conditions dd.multiline').textContent(),noteSample);
    assert(!(await emailContent.locator('body').innerText()).includes('第二受付'));
  }
  await fullReview.getByRole('button',{name:'編集に戻る'}).click();
  assert.equal(await composer.getByLabel('本文',{exact:true}).inputValue(),'隔離試験の正式受注内容');
  assert.equal(await composer.locator('[data-files] li').count(),process.argv.includes('--paui132-history-check')?6:1);
  await composer.getByRole('button',{name:'送信内容を確認'}).click();
  await fullReview.getByRole('button',{name:'確認した内容で送信する'}).waitFor();
  await emailContent.locator('img').first().waitFor();
  await emailContent.locator('img').evaluateAll(images=>Promise.all(images.map(image=>image.decode())));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
  const scrollArea=fullReview.locator('[data-review-scroll]');
  assert(await scrollArea.evaluate(el=>el.scrollHeight<=el.clientHeight+2 && el.scrollWidth<=el.clientWidth+2),'full email fits initially');
  await capture('isolated-mail-send-review',fullReview.getByRole('button',{name:'確認した内容で送信する'}));
  if(process.argv.includes('--paui134-changed-to')){
    assert.match(await fullReview.locator('[data-review-facts]').innerText(),/alternate-customer@example\.invalid/u);
    assert.match(await composer.getByLabel('件名',{exact:true}).inputValue(),/隔離正式受注/u);
  }
  assert.equal(sent.length,before);
  await fullReview.getByRole('button',{name:'確認した内容で送信する'}).click();
  await fullReview.waitFor({state:'detached',timeout:30000}).catch(async error=>{console.error('formal composer diagnostic:',JSON.stringify({count:await composer.count(),sent:sent.length,visibleText:(await page.locator('body').innerText()).slice(-3500)}));throw error;});
  assert.equal(sent.length,before+1);assert.equal(sent.at(-1).recipient,destination);assert.deepEqual(sentPdf(sent.at(-1).mime),quote);
  const htmlPart=/Content-Type: text\/html; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)/u.exec(sent.at(-1).mime);
  const deliveredHtml=Buffer.from(htmlPart[1],'base64').toString('utf8');
  assert.match(deliveredHtml,/ara-tech-logo-horizontal-white\.png/u);
  assert.match(deliveredHtml,/ara-tech-line-official-qr\.png/u);
  assert.match(deliveredHtml,/隔離試験の正式受注内容/u);
  if(process.env.PAUI192_EVIDENCE_DIR){
    assert.equal(process.env.ARA_CI_FIXTURE,'isolated-container');
    const output=process.env.PAUI192_EVIDENCE_DIR;
    for(const width of [1920,1440,950,390]){
      await page.setViewportSize({width,height:width===390?844:1000});
      for(const theme of ['dark','console','light']){
        await page.locator('#desk-skin').selectOption(theme);
        const logo=page.locator('.top .brand img');
        await logo.evaluate(image=>image.decode());
        assert.equal(await logo.getAttribute('src'),'/img/ara-tech-logo-horizontal-'+(theme==='light'?'black':'white')+'.png');
        if(width<=1080)await page.locator('#mobile-case-list').click();
        const rail=page.locator('#case-rail');
        await rail.waitFor();
        const metrics=await rail.evaluate(node=>{
          const day=node.querySelector('.calendar-month button');
          return [node.offsetWidth,day.offsetHeight,getComputedStyle(day).fontSize];
        });
        assert.deepEqual(metrics,[306,34,'14px']);
        if(width<=1080){
          await page.screenshot({path:path.join(output,`${width}-${theme}-rail.png`)});
          await page.locator('#mobile-case-close').click();
        }
        for(const name of ['overview','conversation','schedule','estimate','invoice','documents','history']){
          await page.locator('[data-tab="'+name+'"]').click();
          await page.locator('[data-tab="'+name+'"].active').waitFor();
          if(name==='estimate')await page.getByRole('button',{name:'発行済み確認書を見る',exact:true}).waitFor();
          if(name==='estimate')await page.locator('.pa-order-original canvas').first().waitFor();
          if(name==='documents'){
            await page.locator('#material-grid .material-thumb canvas').nth(1).waitFor();
          }
          if(name==='conversation')await page.locator('[data-message] .material-thumb canvas').first().waitFor();
          await page.evaluate(()=>document.fonts.ready);
          assert(await page.locator('.tabs').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'all tabs fit '+width);
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),width+' '+theme+' '+name);
          await page.screenshot({path:path.join(output,`${width}-${theme}-${name}.png`)});
        }
      }
    }
    await page.setViewportSize({width:1440,height:900});
    await page.locator('#desk-skin').selectOption('dark');
    await page.locator('[data-tab="estimate"]').click();
  }
  if(process.env.PAUI186_EVIDENCE_DIR){
    const [job]=await rows("select id,aggregate_id,state,provider_message_id from pa_commercial_outbox where inquiry_id=$1 and job_kind='confirmation'",[caseId]);
    assert.equal(job.state,'sent');
    const isFixture=(process.env.ARA_CI_FIXTURE==='isolated-container');
    assert(isFixture);
    for(const width of [1440,950,390]){
      await page.setViewportSize({width,height:width===390?844:1000});
      await page.getByRole('button',{name:'見積・正式受注',exact:true}).click();
      await page.getByRole('button',{name:'発行済み確認書を見る',exact:true}).waitFor();
      await page.locator('.pa-order-delivery-facts').scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(process.env.PAUI186_EVIDENCE_DIR,'186-order-'+width+'.png')});
      await page.locator('[data-tab="conversation"]').click();
      const msg=page.locator('[data-message="'+job.provider_message_id+'"]');
      await msg.waitFor();
      assert.equal(await msg.count(),1);
      await page.waitForFunction(()=>Boolean(document.querySelector('[data-mail-sync-state="success"],[data-mail-sync-state="unlinked"],[data-mail-sync-state="error"]')));
      await msg.scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(process.env.PAUI186_EVIDENCE_DIR,'186-mail-'+width+'.png')});
      await page.locator('[data-tab="documents"]').click();
      await page.locator('[data-archive-offer="'+job.aggregate_id+'"]').click();
      const archive=page.getByRole('dialog',{name:/発行時条件から再生成した確認書 第1版/u});
      await archive.locator('canvas').nth(3).waitFor();
      for(let pageNumber=2;pageNumber<=4;pageNumber++){
        await archive.getByRole('button',{name:'次頁',exact:true}).click();
        assert.equal(await archive.locator('output').textContent(),pageNumber+' / 4');
      }
      for(let i=0;i<3;i++)await archive.getByRole('button',{name:'前頁',exact:true}).click();
      await page.screenshot({path:path.join(process.env.PAUI186_EVIDENCE_DIR,'186-issued-'+width+'.png')});
      await archive.getByRole('button',{name:'閉じる',exact:true}).click();
      await page.locator('[data-tab="history"]').click();
      await page.getByRole('heading',{name:'業務履歴',exact:true}).waitFor();
      assert.equal(await page.locator('[data-archive-offer="'+job.aggregate_id+'"]').count(),1);
      await page.locator('[data-tab="schedule"]').click();
      await page.locator('[data-appointment-new]').click();
      const schedule=page.locator('#appointment-form');
      await schedule.locator('[name=appointment_date]').fill('2026-12-26');
      assert.equal(await schedule.locator('#appointment-written-date').textContent(),'（土）');
      await schedule.locator('[name=appointment_date]').fill('2026-12-28');
      assert.equal(await schedule.locator('#appointment-written-date').textContent(),'（月）');
      await schedule.locator('[name=start_time]').fill('1510');
      await schedule.locator('[name=end_time]').fill('17');
      await schedule.locator('[name=end_time]').press('Tab');
      assert.equal(await schedule.locator('[name=start_time]').inputValue(),'15:10');
      assert.equal(await schedule.locator('[name=end_time]').inputValue(),'17:00');
      await schedule.locator('[name=end_time]').press('ArrowDown');
      const quarter=schedule.locator('#clock-options-end_time').getByRole('button',{name:'17:15',exact:true});
      await quarter.scrollIntoViewIfNeeded();
      await page.screenshot({path:path.join(process.env.PAUI186_EVIDENCE_DIR,'186-schedule-'+width+'.png')});
      await quarter.click();
      assert.equal(await schedule.locator('[name=end_time]').inputValue(),'17:15');
      await schedule.locator('[data-appointment-cancel]').click();
    }
    await page.setViewportSize({width:1440,height:900});
    console.log('PAUI-186 candidate browser evidence: 3 widths, one indexed message, one immutable offer, appointment inputs');
  }
  if(process.argv.includes('--paui132-history-check')){
    const [savedOffer]=await rows('select snapshot from pa_contract_offers where inquiry_id=$1',[caseId]);
    assert.equal(savedOffer.snapshot.customer_acknowledgement.special_notes,noteSample);
    assert.equal(savedOffer.snapshot.customer_acknowledgement.receipt_layout_version,'V4.2');
    const [job]=await rows("select id,provider_message_id from pa_commercial_outbox where inquiry_id=$1 and job_kind='confirmation'",[caseId]);
    const indexed=await rows('select inquiry_id,gmail_message_id,gmail_thread_id,to_addresses,attachment_metadata from pa_gmail_message_index where inquiry_id=$1 and gmail_message_id=$2',[caseId,job.provider_message_id]);
    assert.equal(indexed.length,1,'formal delivery indexed');assert.equal(indexed[0].inquiry_id,caseId);assert.equal(indexed[0].gmail_message_id,sent.at(-1).id);assert.equal(indexed[0].gmail_thread_id,sent.at(-1).threadId);
    assert(indexed[0].to_addresses.includes(destination));assert.deepEqual(indexed[0].attachment_metadata.map(a=>a.original_filename),['隔離見積書 日本語.pdf','追加資料.txt','追加資料.txt','試験表.xlsx','試験文書.docx','試験表.csv','試験画像.png']);
    const foreignCase=randomUUID();await rows("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status) values($1,'PA-FOREIGN-HISTORY','隔離別案件',$2,'PA_EVENT','new_inquiry')",[foreignCase,email]);
    const foreignPath='/data/mail-attachment-download/'+foreignCase+'/'+job.provider_message_id+'/'+encodeURIComponent(indexed[0].attachment_metadata[1].id);
    const foreign=await page.request.get(origin+'/api/pa-workspace-read?path='+encodeURIComponent(foreignPath),{headers:{authorization:'Bearer '+readonlyToken}});assert.equal(foreign.status(),403);
    await page.reload();
    await page.locator('.tabs [data-tab=conversation]').click();
    const historyCard=page.locator('[data-message="'+job.provider_message_id+'"]');await historyCard.waitFor({timeout:10000});
    assert.match(await historyCard.innerText(),/隔離正式受注/u);
    const ordered=await historyCard.locator('.attachment-card .material-name').allTextContents();
    assert.deepEqual(ordered,indexed[0].attachment_metadata.map(file=>file.original_filename));
    assert(await historyCard.locator('.attachment-strip').evaluate(el=>el.scrollLeft===0));
    await historyCard.getByRole('button',{name:'全文を表示'}).click();await historyCard.getByText(/隔離試験の正式受注内容/u).waitFor();
    assert.match(await historyCard.innerText(),/隔離見積書 日本語.pdf/u);assert.match(await historyCard.innerText(),/追加資料.txt/u);
    await historyCard.getByRole('button',{name:'隔離見積書 日本語.pdf の拡大プレビュー'}).click();
    const pdfDialog=page.getByRole('dialog');await pdfDialog.locator('canvas').waitFor();
    const pdfDownloadPromise=page.waitForEvent('download');await pdfDialog.getByRole('link',{name:'原本をダウンロード'}).click();
    const pdfDownload=await pdfDownloadPromise;assert.equal(pdfDownload.suggestedFilename(),'隔離見積書 日本語.pdf');assert.deepEqual(fs.readFileSync(await pdfDownload.path()),quote);
    await pdfDialog.getByRole('button',{name:'閉じる',exact:true}).click();
    for(const [i,expected] of ['fixture reference','second distinct content'].entries()){
      await historyCard.getByRole('button',{name:'追加資料.txt の拡大プレビュー'}).nth(i).click();
      const dialog=page.getByRole('dialog');await dialog.getByRole('link',{name:'原本をダウンロード'}).waitFor();
      const downloadPromise=page.waitForEvent('download');await dialog.getByRole('link',{name:'原本をダウンロード'}).click();
      const downloaded=await downloadPromise;assert.equal(downloaded.suggestedFilename(),'追加資料.txt');assert.deepEqual(fs.readFileSync(await downloaded.path()),Buffer.from(expected));
      await dialog.getByRole('button',{name:'閉じる',exact:true}).click();
    }
    for(const [name,expected] of [['試験表.xlsx',fs.readFileSync(path.join(root,'tests/fixtures/paui134/fixture.xlsx'))],['試験文書.docx',fs.readFileSync(path.join(root,'tests/fixtures/paui134/fixture.docx'))],['試験表.csv',Buffer.from('a,b\r\n1,2\r\n')],['試験画像.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgqP8PAAIBAX+15rfNAAAAAElFTkSuQmCC','base64')]]){
      await historyCard.getByRole('button',{name:name+' の拡大プレビュー'}).click();const dialog=page.getByRole('dialog');
      const downloading=page.waitForEvent('download');await dialog.getByRole('link',{name:'原本をダウンロード'}).click();const file=await downloading;
      assert.equal(file.suggestedFilename(),name);assert.deepEqual(fs.readFileSync(await file.path()),expected);await dialog.getByRole('button',{name:'閉じる',exact:true}).click();
    }
    if(process.env.PAUI192_EVIDENCE_DIR){
      const before=sent.length;
      const [saved]=await rows('select provider_thread_id from pa_commercial_outbox where id=$1',[job.id]);
      await rows('delete from pa_gmail_message_index where inquiry_id=$1 and gmail_message_id=$2',[caseId,job.provider_message_id]);
      await rows('delete from pa_gmail_thread_links where inquiry_id=$1 and gmail_thread_id=$2',[caseId,saved.provider_thread_id]);
      await page.reload();
      await page.locator('[data-tab="conversation"]').click();
      await historyCard.waitFor();
      await historyCard.locator('canvas').first().waitFor();
      assert.equal(await historyCard.count(),1);
      assert.equal((await rows('select 1 from pa_gmail_message_index where inquiry_id=$1 and gmail_message_id=$2',[foreignCase,job.provider_message_id])).length,0);
      assert.equal(sent.length,before);
      console.log('Unindexed confirmation read-only recovery: same message once, foreign case zero, no resend');
    }
    console.log('PAUI-132 synthetic formal sent history index and reload card PASS');
  }
  const [outbox]=await rows("select secret_envelope from pa_commercial_outbox where inquiry_id=$1 and job_kind='confirmation'",[caseId]);
  const customerUrl=decryptSecret(outbox.secret_envelope);assert.equal(new URL(customerUrl).origin,origin);
  const customerContext=await browser.newContext({viewport:{width:390,height:844}});
  try{
    await customerContext.route('**/*',route=>new URL(route.request().url()).origin===origin||route.request().url().startsWith('blob:')?route.continue():route.abort());
    const customer=await customerContext.newPage();await customer.goto(customerUrl);await customer.locator('#page').waitFor();
    assert.match(await customer.locator('#quote-filename').innerText(),/隔離見積書 日本語\.pdf/u);
    const download=customer.waitForEvent('download');await customer.locator('#save-quote').click();assert.deepEqual(fs.readFileSync(await (await download).path()),quote);
    await customer.locator('#confirmer').fill('隔離試験の確認者');assert.equal(await customer.locator('#submit').isDisabled(),true);
    await customer.locator('#agree').check();await customer.locator('#submit').click();await customer.locator('#dialog-accept').click();await customer.locator('#accepted').waitFor();
    const receipt=customer.waitForEvent('download');await customer.locator('#save-receipt').click();assert.equal(fs.readFileSync(await (await receipt).path()).subarray(0,5).toString('ascii'),'%PDF-');
  }finally{await customerContext.close();}
  const [contract]=await rows('select snapshot from pa_contracts where inquiry_id=$1',[caseId]);assert.equal(contract.snapshot.acceptance.agreed,true);assert.equal(contract.snapshot.estimate.sha256,sha(quote));
  if(process.argv.includes('--paui134-changed-to')){
    const [original]=await rows('select email,first_form_data from pa_inquiries where id=$1',[caseId]);
    assert.equal(original.email,email);assert.equal(original.first_form_data.contact_email,email);
    assert.equal(contract.snapshot.recipient,destination);
    const [job]=await rows("select recipient,subject,body_text from pa_commercial_outbox where inquiry_id=$1 and job_kind='confirmation'",[caseId]);
    assert.equal(job.recipient,destination);assert.equal(job.subject,'隔離正式受注');assert.match(job.body_text,/隔離試験の正式受注内容/u);
    const [receiptJob]=await rows("select recipient,state from pa_commercial_outbox where inquiry_id=$1 and job_kind='accept_receipt'",[caseId]);
    assert(receiptJob,'customer agreement creates a receipt delivery record');
    assert.equal(receiptJob.recipient,destination);
    assert.equal(receiptJob.state,'sent');
    assert(sent.some(message=>message.recipient===destination&&message!==sent[before]),'receipt is delivered to the changed address');
  }
  if(process.argv.includes('--legacy-dates')){
    const [refs]=await rows('select c.id contract_id,s.current_estimate_revision_id estimate_id from pa_contracts c join pa_case_commercial_state s on s.inquiry_id=c.inquiry_id where c.inquiry_id=$1',[caseId]);
    await rows(`insert into pa_billings(id,inquiry_id,billing_number,contract_id,estimate_revision_id,amount_minor,invoice_policy,invoice_delivery_state,due_date,due_basis,customer_planned_payment_on,agreement_evidence,operation_id,created_by)
      values($1,$2,1,$3,$4,110000,'no_separate_invoice','not_required','2026-12-20','{"status":"agreed","evidence":"fixture original"}','2026-12-15','{}',$5,$6)`,[randomUUID(),caseId,refs.contract_id,refs.estimate_id,randomUUID(),process.env.PA_MAIL_OWNER_USER_ID]);
  }
  const delayed=process.argv.includes('--paui134-read-race')?armDelayedReads(caseId):null;
  await page.reload();
  if(delayed)await Promise.all([delayed.payments.started,delayed.audit.started]);
  if(delayed)await rows("insert into pa_payment_records(id,inquiry_id,payment_date,amount,payment_method,confirmation_memo,confirmed_by,confirmed_by_label) values($1,$2,'2026-12-01',50000,'cash','fixture legacy record',$3,'fixture owner')",[randomUUID(),caseId,process.env.PA_MAIL_OWNER_USER_ID]);
  await page.getByRole('button',{name:'請求・入金',exact:true}).click();await page.getByRole('button',{name:'請求・入金の操作',exact:true}).click();
  if(process.argv.includes('--legacy-dates')){
    await page.getByText('既存請求書の期限・予定日').click();await page.getByText('fixture original').waitFor();
    await page.getByRole('button',{name:'請求 #1の期限・予定日を変更'}).click();const dates=page.getByRole('dialog',{name:'支払期限・予定日の変更'});
    await dates.getByLabel('合意した支払期限（未確定の場合は空欄）').fill('2026-12-25');await dates.getByLabel('先方から連絡された支払予定日').fill('2026-12-23');
    await dates.getByLabel('変更理由（必須）').fill('fixture reason');await dates.getByLabel('合意または先方連絡の根拠（必須）').fill('fixture evidence');
    const update=page.waitForResponse(response=>response.url().includes('surface=commercial')&&response.request().postDataJSON()?.action==='change_billing_payment_dates');
    await dates.getByRole('button',{name:'根拠を確認して変更'}).click();const result=await update;assert.equal(result.status(),200,await result.text());
    const [record]=await rows('select due_date::text,customer_planned_payment_on::text,due_basis from pa_billings where inquiry_id=$1',[caseId]);
    assert.equal(record.due_date,'2026-12-25');assert.equal(record.customer_planned_payment_on,'2026-12-23');assert.equal(record.due_basis.evidence,'fixture evidence');
  }
  if(separateInvoice){
    await page.getByRole('button',{name:'請求書を登録・改訂'}).click();let dialog=page.getByRole('dialog',{name:'請求書を登録・改訂'});
    await dialog.getByLabel('請求書PDF原本（必須）').setInputFiles({name:'隔離請求書.pdf',mimeType:'application/pdf',buffer:quote});
    await dialog.getByLabel('税込総額（円）（必須）').fill('110000');await dialog.getByRole('button',{name:'原本と金額を確認'}).click();
    dialog=page.getByRole('dialog',{name:'請求書原本と総額の確認'});await dialog.getByLabel('原本と総額が一致していることを確認しました（必須）').check();
    await dialog.getByLabel('支払い基準').selectOption('yes');await dialog.getByRole('button',{name:'確認して登録'}).click();
    if(process.argv.includes('--paui137-invoice-mime')){
      await page.getByRole('button',{name:'請求書 第1版を送る'}).click();
      const invoice=page.getByRole('dialog',{name:'請求書メールを作成'}),beforeInvoice=sent.length;
      await invoice.getByLabel('To',{exact:true}).fill(email);await invoice.getByRole('button',{name:'送信内容を確認'}).click();
      await invoice.getByText('送信前の確認').waitFor();assert.equal(sent.length,beforeInvoice);
      await invoice.getByLabel('宛先・件名・本文・添付・請求書を確認しました').check();await invoice.getByRole('button',{name:'確認した内容で送信する'}).click();
      await invoice.waitFor({state:'detached'});
      assert.equal(sent.length,beforeInvoice+1);assert.equal(sent.at(-1).recipient,email);assert.deepEqual(sentPdf(sent.at(-1).mime),quote);
      const [job]=await rows("select state,provider_message_id,provider_thread_id from pa_commercial_outbox where inquiry_id=$1 and job_kind='invoice'",[caseId]);
      assert.equal(job.state,'sent');assert.equal(job.provider_message_id,sent.at(-1).id);assert.equal(job.provider_thread_id,sent.at(-1).threadId);
      assert.equal(await invoice.count(),0,'confirmed invoice closes without manual dismissal');
    }
  }else{
    await page.getByRole('button',{name:'見積 第1版を支払い基準にする'}).click();const dialog=page.getByRole('dialog',{name:'支払い基準を確認'});
    await dialog.getByLabel('原本と総額を確認し、この書類を支払い確認に使います（必須）').check();await dialog.getByRole('button',{name:'この書類を基準にする'}).click();
  }
  await page.getByRole('button',{name:'入金を確認'}).click();let dialog=page.getByRole('dialog',{name:'入金を確認'});
  await dialog.getByLabel('受領方法（必須）').selectOption(separateInvoice?'bank_transfer':'cash');
  if(delayed)await dialog.getByLabel('過去の記録を確認した内容（必須）').fill('合成の旧入金を確認');
  await dialog.getByLabel('この総額を実際に受け取ったことを確認しました（必須）').check();await dialog.getByRole('button',{name:'確認を記録する'}).click();
  await page.getByText(/入金確認済み/u).first().waitFor();
  assert.notEqual((await rows('select status from pa_inquiries where id=$1',[caseId]))[0].status,'closed');
  await page.getByRole('button',{name:'案件完了を確認'}).click();dialog=page.getByRole('dialog',{name:'案件完了の確認'});
  await dialog.getByLabel('業務が終了したことを確認しました（必須）').check();await dialog.getByLabel('未解決の確認事項がないことを確認しました（必須）').check();
  const closeResponse=page.waitForResponse(response=>response.url().includes('surface=commercial')&&response.request().postDataJSON()?.action==='close_business_case');
  await dialog.getByRole('button',{name:'確認して案件を完了'}).click();
  const closed=await closeResponse;
  if(closed.status()!==200){
    const response=await closed.json();assert.equal(response.code,'case_attention_unresolved');
    assert.notEqual((await rows('select status from pa_inquiries where id=$1',[caseId]))[0].status,'closed');
    await page.locator('[data-tab="conversation"]').click();
    await page.getByRole('button',{name:'確認済みにする',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('[data-action="mark-read"]'));
    await page.getByRole('button',{name:'請求・入金',exact:true}).click();await page.getByRole('button',{name:'請求・入金の操作',exact:true}).click();
    await page.getByRole('button',{name:'案件完了を確認'}).click();dialog=page.getByRole('dialog',{name:'案件完了の確認'});
    await dialog.getByLabel('業務が終了したことを確認しました（必須）').check();await dialog.getByLabel('未解決の確認事項がないことを確認しました（必須）').check();
    const retry=page.waitForResponse(response=>response.url().includes('surface=commercial')&&response.request().postDataJSON()?.action==='close_business_case');
    await dialog.getByRole('button',{name:'確認して案件を完了'}).click();const after=await retry;assert.equal(after.status(),200,await after.text());
  }
  await waitForAsync(async()=>(await rows('select status from pa_inquiries where id=$1',[caseId]))[0].status==='closed','DB case closed');
  if(delayed){
    const savedPayments=page.locator('.group').filter({has:page.getByRole('heading',{name:'保存済み入金記録',exact:true})});
    await savedPayments.getByText(/2026-12-01/u).waitFor();
    await page.locator('[data-tab="overview"]').click();
    const recent=page.locator('.group').filter({has:page.getByRole('heading',{name:/最近の動き/u})});
    await recent.getByText('案件の対応を完了').first().waitFor().catch(async error=>{console.error('recent audit state:',await recent.innerText());throw error;});
    assert.deepEqual(delayed.payments.snapshot,[],'held response must predate the synthetic payment');
    const lateResponses=['payments','audit'].map(name=>page.waitForResponse(response=>new URL(response.url()).searchParams.get('path')===`/data/case/${caseId}/${name}`));
    const late=[delayed.payments,delayed.audit].map(gate=>gate.completed);
    delayed.payments.release();delayed.audit.release();await Promise.all(late);
    assert.deepEqual((await Promise.all(lateResponses)).map(response=>response.status()),[200,503]);
    await page.waitForLoadState('networkidle');
    assert.equal(await recent.locator('.read-error').count(),0,'late audit failure must not replace newer audit readback');
    assert(await recent.getByText('案件の対応を完了').count()>0,'newer audit readback stays visible');
    await page.locator('[data-tab="history"]').click();
    const closureAudit=page.locator('article.record').filter({hasText:'paui133_business_closed'});
    await page.getByText('監査記録・内部通知',{exact:true}).click();
    await closureAudit.locator('summary').click();
    await closureAudit.getByText('paui133_business_closed',{exact:true}).waitFor();
    await page.locator('[data-tab="invoice"]').click();
    assert.equal(await savedPayments.getByText(/2026-12-01/u).count(),1,'late pre-payment read must not erase the newer record');
    assert.equal((await rows("select count(*)::int n from pa_inquiry_audit where inquiry_id=$1 and action='paui133_business_closed'",[caseId]))[0].n,1);
  }
  assert.equal((await rows('select count(*)::int n from pa_payment_records where inquiry_id=$1',[caseId]))[0].n,delayed?1:0);
  assert.equal((await rows('select count(*)::int n from pa_contracts where inquiry_id=$1',[caseId]))[0].n,1);
  return {formalConsent:true,quoteOriginalMatched:true,paymentBasis:separateInvoice?'invoice':'estimate',paymentAndCompletionSeparate:true,simulatedSends:sent.length};
}

async function runCommerce({ page, browser, origin, inquiry, rows, sent, separateInvoice, multiplePayments }) {
  const caseId = inquiry.id;
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText('Synthetic event JPY 110,000', { x: 45, y: 730 });
  const quote = Buffer.from(await pdf.save());
  const mainThread = sent.at(-1).threadId;
  const click = (name, scope = page) => scope.getByRole('button', { name, exact: true }).click();
  const tab = async (name, action) => { if(name==='正式受注'||name==='見積')await click('見積・正式受注');else {await click(name);await click(action);} };
  const listCase=page.locator('[data-case="'+caseId+'"]');
  const caseRead=origin+'/api/pa-mail?surface=commercial&view=case&case_id='+caseId;
  const transact=(data,token='fixture-admin')=>page.request.post(origin+'/api/pa-mail?surface=commercial',{
    data,headers:{origin,authorization:'Bearer '+token}
  });
  const getCase=async()=>{
    const response=await page.request.get(caseRead,{headers:{authorization:'Bearer fixture-admin'}});
    assert.equal(response.status(),200,await response.text());
    return (await response.json()).result;
  };
  const legacyBridge=process.argv.includes('--paui114-legacy-bridge');
  if(legacyBridge){
    await rows("update pa_case_progress set estimate_approved_on='2026-11-03',booking_confirmed_on='2026-11-05' where inquiry_id=$1",[caseId]);
    await page.reload();
    await page.locator('#head-state').getByText('旧工程の受注記録・正式確認待ち',{exact:true}).waitFor();
    assert.equal((await getCase()).summary.accepted_contract_id,null);
    await click('請求・入金');
    await click('請求・入金の操作');
    await page.getByText('正式受注の成立後に請求・入金を操作できます。',{exact:true}).waitFor();
  }
  await tab('見積', '見積・正式受注の操作');
  await click('見積のその他の操作');
  if(legacyBridge){
    await page.locator('[data-legacy-order]').getByText('2026-11-03',{exact:true}).waitFor();
    await page.locator('[data-legacy-order]').getByText('2026-11-05',{exact:true}).waitFor();
  }
  await reviewPdf(page, '見積書', quote, '隔離見積書 日本語.pdf');
  await page.getByText(/見積書送信済み/u).waitFor();
  await listCase.getByText('見積 第1版',{exact:true}).waitFor();
  await page.getByText('見積・正式受注の履歴',{exact:true}).click();
  await page.locator('#estimate-commercial').getByText('第1版（現行）',{exact:false}).waitFor();
  assert.equal(sent.length, 4);
  assert.equal(sent.at(-1).threadId, mainThread);
  assert.deepEqual(sentPdf(sent.at(-1).mime), quote);

  await page.getByText('発行済み・旧手順の確認',{exact:true}).click();
  await click('正式受注確認を発行準備');
  let review = page.locator('.pa-confirmation-preview-dialog');
  await review.locator('.pa-confirmation-preview__fingerprint').waitFor();
  await review.getByLabel('上記の内容を確認しました。').check();
  await click('この内容で正式受注確認を発行する（送信しない）', review);
  await click('正式受注確認を発行する（送信しない）', page.locator('.pa-confirmation-final-dialog'));
  if(process.argv.includes('--paui114-estimates')){
    await page.getByRole('button',{name:'正式受注確認を送る',exact:true}).waitFor();
    const active=await getCase();
    const previous=active.summary.current_estimate_revision_id;
    const issue=await transact({action:'issue_estimate',case_id:caseId,expected_revision:active.state.revision,
      expected_current:previous,operation_id:randomUUID(),document_id:randomUUID(),filename:'承認前の変更.pdf',
      content_base64:quote.toString('base64'),sha256:sha(quote),amount_minor:110000,currency:'JPY',
      tax_basis:'tax_included',conditions:{test:'candidate'},source_kind:'managed_send',confirmation_mode:'DIRECT_CONFIRM_WITH_ESTIMATE',
      body:'検証用の登録',cc_addresses:[]});
    assert.equal((await issue.json()).code,'confirmation_already_active');
    const candidates=await (await transact({action:'recovery_candidates',case_id:caseId})).json();
    const source=candidates.result.find(item=>item.filename==='隔離見積書 日本語.pdf');
    assert(source,'The fixture indexes the exact original from the estimate delivery');
    const recovery=await transact({action:'recover_estimate',case_id:caseId,expected_revision:active.state.revision,
      expected_current:previous,operation_id:randomUUID(),document_id:randomUUID(),mode:'current',
      amount_minor:110000,currency:'JPY',tax_basis:'tax_included',conditions:{test:'alternative'},
      gmail_message_id:source.gmail_message_id,gmail_attachment_id:source.gmail_attachment_id});
    assert.equal((await recovery.json()).code,'confirmation_already_active');
    assert.equal((await getCase()).summary.active_offer_id,active.summary.active_offer_id);
    await click('送信済みメールから見積を登録');
    const recoveryDialog=page.getByRole('dialog',{name:'送信済みメールから見積を登録'});
    await recoveryDialog.getByRole('combobox',{name:'送信済みPDF'}).waitFor();
    const sourceIndex=candidates.result.findIndex(item=>item===source);
    await recoveryDialog.getByRole('combobox',{name:'送信済みPDF'}).selectOption(String(sourceIndex));
    assert.equal(await recoveryDialog.getByRole('radio',{name:'現在の見積として登録'}).count(),0);
    const manualAmount=recoveryDialog.getByLabel('見積金額（円）',{exact:false});
    await page.waitForFunction(()=>!document.querySelector('.pa-recovery-dialog button[type=submit]')?.disabled||
      !document.querySelector('.pa-recovery-dialog input[name=amount]')?.disabled);
    if(await manualAmount.isVisible())await manualAmount.fill('110000');
    await click('再送せず登録',recoveryDialog);
    await recoveryDialog.waitFor({state:'hidden'});
    await click('確認を失効して見積を改訂');
    const revision=page.getByRole('dialog',{name:'正式受注確認の失効と見積改訂'});
    await revision.getByLabel('改訂理由',{exact:false}).fill('隔離検証で顧客との条件を見直す');
    await click('確認を失効して改訂を開始',revision);
    await page.getByRole('button',{name:'見積原本を登録（送信しない）',exact:true}).waitFor();
    const draft=await getCase();
    assert.equal(draft.summary.active_offer_id,null);
    assert.equal(draft.state.estimate_change_state,'reconfirming');
    assert.equal(draft.summary.current_estimate_revision_id,previous);
    assert.equal(draft.offers.find(offer=>offer.id===active.summary.active_offer_id).state,'revoked');
    assert.equal(sent.length,4);
    const evidence=await rows('select registration_mode from pa_estimate_delivery_evidence where inquiry_id=$1',[caseId]);
    assert.deepEqual(evidence,[{registration_mode:'historical'}]);
    await click('見積原本を登録（送信しない）');
    const registration=page.getByRole('dialog',{name:'見積原本を登録',exact:true});
    await click('金額を表示・入力',registration);
    await registration.getByLabel('税込金額（円）').fill('110000');
    await registration.locator('input[type=file]').setInputFiles({name:'隔離改訂見積.pdf',mimeType:'application/pdf',buffer:quote});
    const readback=page.waitForResponse(response=>response.url()===caseRead&&response.status()===200&&
      response.json().then(data=>data.result.summary.current_estimate_revision_id!==previous));
    await click('原本を登録（メールは送信しない）',registration);
    await readback;
    const next=await getCase();
    assert(next.summary.current_estimate_version>active.summary.current_estimate_version);
    assert.equal(next.estimates.find(estimate=>estimate.id===next.summary.current_estimate_revision_id).delivery,null);
    assert.equal(next.estimates.find(estimate=>estimate.id===previous).delivery.state,'sent');
    assert.equal(sent.length,4);
    return {activeProtected:true,legacyPdfRecoveredAsHistory:true,explicitRevision:true,simulatedSends:sent.length};
  }
  await click('正式受注確認を送る');
  assert.equal(sent.length, 4);
  review = page.locator('.pa-confirmation-preview-dialog');
  await review.locator('.pa-confirmation-preview__fingerprint').waitFor();
  await review.getByLabel('上記の内容を確認しました。').check();
  await click('正式受注確認を送る', review);
  const final = page.locator('.pa-confirmation-final-dialog');
  const [sendOffer] = await Promise.all([
    page.waitForResponse(res => res.url().includes('surface=commercial') && res.request().postDataJSON()?.action === 'dispatch_outbox'),
    final.getByRole('button', { name: /送信する/u }).click()
  ]);
  assert.equal(sendOffer.status(), 200, await sendOffer.text());
  assert.equal(sent.length, 5);
  assert.equal(sent.at(-1).threadId, mainThread);

  const [outbox] = await rows("select secret_envelope from pa_commercial_outbox where inquiry_id=$1 and job_kind='confirmation'", [caseId]);
  const customerUrl = decryptSecret(outbox.secret_envelope);
  assert.equal(new URL(customerUrl).origin, origin);
  assert(sent.at(-1).mime.split(/\r?\n--/u).some(part =>
    /Content-Transfer-Encoding: base64/iu.test(part) &&
    Buffer.from(part.split(/\r?\n\r?\n/u).at(-1).replace(/\s/gu, ''), 'base64').toString('utf8').includes(customerUrl)));
  const customerContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await customerContext.route('**/*', route =>
      new URL(route.request().url()).origin === origin || route.request().url().startsWith('blob:')
        ? route.continue() : route.abort());
    const customer = await customerContext.newPage();
    await customer.goto(customerUrl);
    await customer.locator('#page').waitFor();
    assert.equal(new URL(customer.url()).hash, '');
    assert.match(await customer.locator('#quote-filename').innerText(), /隔離見積書 日本語\.pdf/u);
    const cancellation = customer.locator('#cancel-bands:visible, #cancel-text:visible');
    assert.match(await cancellation.innerText(), /%|％/u);
    assert((await customer.locator('#due-date').innerText()).trim());
    const quoteFile = customer.waitForEvent('download');
    await customer.locator('#save-quote').click();
    const quoteDownload = await quoteFile;
    assert.equal(quoteDownload.suggestedFilename(), '隔離見積書 日本語.pdf');
    assert.deepEqual(fs.readFileSync(await quoteDownload.path()), quote);
    const submit = customer.locator('#submit');
    await customer.locator('#confirmer').fill('隔離試験の確認者');
    assert.equal(await submit.isDisabled(), true);
    await customer.locator('#agree').check();
    await submit.click();
    assert.equal(sent.length, 5);
    await customer.locator('#dialog-accept').click();
    await customer.locator('#accepted').waitFor();
    assert.equal(sent.length, 6);
    const receiptFile = customer.waitForEvent('download');
    await customer.locator('#save-receipt').click();
    const receiptDownload = await receiptFile;
    assert.match(receiptDownload.suggestedFilename(), /^正式受注確認書_.*\.pdf$/u);
    assert.equal(fs.readFileSync(await receiptDownload.path()).subarray(0, 5).toString('ascii'), '%PDF-');
  } finally {
    await customerContext.close();
  }
  const [contract] = await rows('select snapshot from pa_contracts where inquiry_id=$1', [caseId]);
  assert.equal(contract.snapshot.acceptance.agreed, true);
  assert.equal(contract.snapshot.estimate.sha256, sha(quote));

  await page.reload();
  await listCase.getByText('見積 第1版 / 同意 第1版',{exact:true}).waitFor();
  const acceptedLabel='顧客同意済み / 見積 第1版';
  await page.getByText('見積・正式受注の履歴',{exact:true}).click();
  await page.locator('#estimate-commercial').getByText(acceptedLabel,{exact:true}).waitFor();
  const inspector=page.locator('#inspector');
  if(await inspector.isVisible())await inspector.getByText(acceptedLabel,{exact:true}).waitFor();
  const accepted=await getCase();
  assert.equal(accepted.summary.accepted_contract_id,accepted.offers.find(offer=>offer.state==='accepted').id);
  assert.equal(accepted.summary.accepted_estimate_revision_id,accepted.summary.current_estimate_revision_id);
  if(legacyBridge){
    const [preserved]=await rows('select estimate_approved_on::text,booking_confirmed_on::text from pa_case_progress where inquiry_id=$1',[caseId]);
    assert.deepEqual(preserved,{estimate_approved_on:'2026-11-03',booking_confirmed_on:'2026-11-05'});
    const legacyEvidence=await rows("select details from pa_inquiry_audit where inquiry_id=$1 and action='legacy_order_evidence_preserved'",[caseId]);
    assert.equal(legacyEvidence.length,1);
    assert.equal(legacyEvidence[0].details.previous_estimate_approved_on,'2026-11-03');
    assert.equal(legacyEvidence[0].details.accepted_contract_id,accepted.summary.accepted_contract_id);
    await click('正式受注');
    await page.locator('[data-legacy-order]').getByText('2026-11-05',{exact:true}).waitFor();
  }
  if(process.argv.includes('--paui114-change')){
    const runSettlement=async amount=>{
      await click('実施・精算を確認');
      const panel=page.getByRole('dialog',{name:'実施・精算確認',exact:true});
      await click('金額を表示・入力',panel);
      assert.equal(await panel.getByLabel('最終精算額（円）').inputValue(),String(amount));
      await panel.getByLabel('確認根拠').fill('実施・精算確認の合成記録');
      const confirmed=page.waitForResponse(response=>response.url()===caseRead&&response.status()===200&&
        response.json().then(data=>Number(data.result.state.final_settlement_minor)===amount));
      await click('実施・精算を確定',panel);
      await confirmed;
    };
    await tab('請求・入金','請求・入金の操作');
    await runSettlement(110000);
    const unpreviewed=await transact({action:'create_confirmed_change_proposal',case_id:caseId});
    assert.equal((await unpreviewed.json()).code,'invalid_confirmation');
    await tab('正式受注','正式受注の操作');
    await click('受注後の変更提案');
    const proposal=page.getByRole('dialog',{name:'受注後の変更提案'});
    await click('金額を表示・入力',proposal);
    await proposal.getByLabel('追加変更額（円）').fill('10000');
    await proposal.getByLabel('変更条件').fill('隔離試験の追加機材');
    await proposal.locator('input[type=file]').setInputFiles({name:'隔離変更見積.pdf',mimeType:'application/pdf',buffer:quote});
    await click('送信内容を確認',proposal);
    const preview=page.getByRole('dialog',{name:'変更提案の送付内容'});
    const send=preview.getByRole('button',{name:'変更提案を送信する',exact:true});
    await preview.getByText('隔離変更見積.pdf').waitFor();
    assert.equal(await send.isDisabled(),true);
    await click('本文・金額を表示',preview);
    assert.equal(await preview.locator('iframe').getAttribute('sandbox'),'');
    await send.click();
    await page.getByRole('button',{name:'変更合意を記録',exact:true}).waitFor();
    assert.equal(sent.length,7);
    assert.equal(sent.at(-1).threadId,mainThread);
    assert.deepEqual(sentPdf(sent.at(-1).mime),quote);
    const pending=await getCase();
    assert.equal(pending.state.unresolved_changes,true);
    assert.equal(pending.state.settlement_state,'unsettled');
    assert.equal(pending.state.final_settlement_minor,null);
    await click('変更合意を記録');
    const agreement=page.getByRole('dialog',{name:'変更合意を記録'});
    await agreement.getByLabel('合意根拠').selectOption('customer_email');
    await agreement.getByLabel('メールID・記録番号').fill('隔離試験の顧客合意メール');
    const agreedRequest=page.waitForResponse(response=>response.url().includes('surface=commercial')&&
      response.request().postDataJSON()?.action==='record_change_agreement');
    await click('確認した合意を記録',agreement);
    const done=await agreedRequest;
    assert.equal(done.status(),200,await done.text());
    const committed=done.request().postDataJSON();
    assert.equal((await (await transact(committed)).json()).result.already_committed,true);
    const changedEvidence=await transact({...committed,evidence:{...committed.evidence,reference:'別の合意'}});
    assert.equal((await changedEvidence.json()).code,'idempotency_payload_mismatch');
    const agreed=await getCase();
    assert.equal(agreed.change_orders[0].state,'agreed');
    assert.equal(agreed.summary.accepted_contract_id,accepted.summary.accepted_contract_id);
    assert.equal(agreed.summary.accepted_estimate_revision_id,accepted.summary.accepted_estimate_revision_id);
    await tab('請求・入金','請求・入金の操作');
    await runSettlement(120000);
    await click('既存書類で請求管理');
    const billing=page.getByRole('dialog',{name:'既存書類で請求管理',exact:true});
    const invoiced=page.waitForResponse(response=>response.url()===caseRead&&response.status()===200&&
      response.json().then(data=>Number(data.result.summary.amount_minor)===120000));
    await click('請求書を別途発行せずに登録',billing);
    await invoiced;
    assert.equal((await rows('select snapshot from pa_contracts where inquiry_id=$1',[caseId]))[0].snapshot.estimate.sha256,sha(quote));
    assert.equal(sent.length,7);
    return {confirmedChange:true,reasonRequired:true,priorSettlementInvalidated:true,unchangedAgreement:true,
      revisedBillingAmount:120000,simulatedSends:sent.length};
  }
  await tab('請求・入金', '請求・入金の操作');
  if(multiplePayments){
    await click('前払いを記録');
    const prepayment=page.getByRole('dialog',{name:'前払いの手動確認'});
    await click('金額を表示・入力',prepayment);
    await prepayment.getByLabel('実際の入金日').fill('2026-11-01');
    await prepayment.getByLabel('確認した前払い額（円）').fill('10000');
    await prepayment.getByLabel('入金方法').selectOption('bank_transfer');
    await prepayment.getByLabel('確認メモ').fill('隔離ブラウザで銀行振込を確認');
    await click('前払いとして記録',prepayment);
    await prepayment.waitFor({state:'hidden'});
  }
  await click('実施・精算を確認');
  const settlement = page.getByRole('dialog', { name: '実施・精算確認', exact: true });
  await click('金額を表示・入力', settlement);
  assert.equal(await settlement.getByLabel('最終精算額（円）').inputValue(), '110000');
  await settlement.getByLabel('確認根拠').fill('隔離ブラウザで実施を確認');
  let legacyPage;
  if(process.argv.includes('--paui114-legacy-race')){
    legacyPage=await page.context().newPage();
    await legacyPage.route('**/js/pa-admin.js?**',route=>route.fulfill({
      contentType:'text/javascript',
      body:`import {renderCommercialWorkspace} from '/js/pa-commercial-admin.js';
        document.getElementById('login-panel').classList.add('hidden');
        for(const id of ['dashboard','detail-card'])document.getElementById(id).classList.remove('hidden');
        const inquiry={id:${JSON.stringify(caseId)},status:'active'};
        renderCommercialWorkspace({case:inquiry,getCurrentCase:()=>inquiry,getAccessToken:async()=>'fixture-admin'});`
    }));
    await legacyPage.goto(origin+'/pa-admin-legacy.html?case='+caseId);
    await legacyPage.getByRole('tab',{name:'請求',exact:true}).click();
    await legacyPage.getByRole('button',{name:'実施・精算を確認',exact:true}).click();
    const legacySettlement=legacyPage.getByRole('dialog',{name:'実施・精算確認',exact:true});
    await legacySettlement.getByLabel('最終精算額（円）').fill('125000');
    await legacySettlement.getByLabel('確認根拠').fill('旧画面に残った隔離試験の確認');
  }
  const settlementWrite = () => page.waitForResponse(response=>response.url().includes('surface=commercial')&&
    response.request().method()==='POST'&&response.request().postDataJSON()?.action==='confirm_settlement');
  const modernResult=legacyPage?settlementWrite():null;
  await click('実施・精算を確定', settlement);
  if(legacyPage){
    assert.equal((await modernResult).status(),200);
    const legacyResult=legacyPage.waitForResponse(response=>response.url().includes('surface=commercial')&&
      response.request().method()==='POST'&&response.request().postDataJSON()?.action==='confirm_settlement');
    await legacyPage.getByRole('button',{name:'実施・精算を確定',exact:true}).click();
    assert.equal((await (await legacyResult).json()).code,'commercial_state_changed');
    assert.equal(Number((await getCase()).state.final_settlement_minor),110000);
    await legacyPage.close();
    console.log('PAUI-114: verified that a stale legacy settlement cannot overwrite CASE DESK.');
  }
  if (separateInvoice) {
    await reviewPdf(page, '請求書', quote, '隔離請求書 日本語.pdf');
    await page.getByText('請求書PDF・送信済み').waitFor();
    assert.equal(sent.length, 7);
    assert.equal(sent.at(-1).threadId, mainThread);
    assert.deepEqual(sentPdf(sent.at(-1).mime), quote);
  } else {
    await click('既存書類で請求管理');
    const billing = page.getByRole('dialog', { name: '既存書類で請求管理', exact: true });
    await billing.getByLabel('合意した支払期限（未確定の場合は空欄）').fill('2026-11-30');
    await click('請求書を別途発行せずに登録', billing);
    assert.equal(sent.length, 6);
  }
  if(process.argv.includes('--paui114-overpay')){
    await click('入金を記録');
    const payment=page.getByRole('dialog',{name:'手動入金確認',exact:true});
    await click('金額を表示・入力',payment);
    await payment.getByLabel('実際の入金日').fill('2026-11-05');
    await payment.getByLabel('確認した金額（円）').fill('111000');
    await payment.getByLabel('入金方法').selectOption('bank_transfer');
    await payment.getByLabel('確認メモ').fill('隔離試験の入金入力');
    await click('入金のみ記録',payment);
    await listCase.getByText(/過払あり/u).waitFor();
    await page.locator('#commercial-actions-host').getByText('過払額：',{exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'案件完了を確認',exact:true}).count(),0);
    const excess=await getCase();
    assert.equal(Number(excess.summary.paid_minor),111000);
    assert.equal(Number(excess.summary.balance_minor),-1000);
    await click('誤登録を訂正');
    const correction=page.getByRole('dialog',{name:'入金記録の訂正'});
    await click('金額を表示・入力',correction);
    await correction.getByLabel('対象記録').selectOption(excess.payments[0].id);
    await correction.getByLabel('訂正差額（減額はマイナス）').fill('-1000');
    await correction.getByLabel('訂正理由').fill('入力額を元の入金証拠と照合し訂正した隔離記録');
    await click('追記で訂正',correction);
    await listCase.getByText(/残額なし/u).waitFor();
    await click('案件完了を確認');
    const final=page.getByRole('dialog',{name:'入金確認と案件完了',exact:true});
    assert.equal(await final.getByLabel('実際の追加入金日').count(),0);
    await final.getByLabel('確認メモ').fill('訂正後の精算を確認した隔離記録');
    await click('全条件を確認して完了',final);
    await page.locator('#head-state').filter({hasText:/入金確認済みで完了/u}).waitFor();
    const settled=await getCase();
    assert.deepEqual(settled.payments,excess.payments);
    assert.equal(settled.adjustments.length,1);
    assert.equal(Number(settled.summary.balance_minor),0);
    return {overpaidDisplayed:true,closeBlockedUntilCorrection:true,originalPaymentPreserved:true,
      zeroBalanceClose:true,simulatedSends:sent.length};
  }

  if(multiplePayments){
    await click('支払期限・予定日を変更');
    const dates=page.getByRole('dialog',{name:'支払期限・予定日の変更'});
    await dates.getByLabel('合意した支払期限（未確定の場合は空欄）').fill('2026-12-10');
    await dates.getByLabel('先方から連絡された支払予定日').fill('2026-12-08');
    await dates.getByLabel('変更理由').fill('隔離検証の期日変更');
    await dates.getByLabel('合意または先方連絡の根拠').fill('合成の連絡記録 #2026-01');
    const dateResponse=page.waitForResponse(response=>response.url().includes('surface=commercial')&&
      response.request().postDataJSON()?.action==='change_billing_payment_dates');
    await click('根拠を確認して変更',dates);
    const dateResult=await dateResponse;
    assert.equal(dateResult.status(),200,await dateResult.text());
    const payload=dateResult.request().postDataJSON();
    const repeat=await transact(payload);
    assert.equal((await repeat.json()).result.already_committed,true);
    const stale=await transact({...payload,operation_id:randomUUID(),due_date:'2026-12-11'});
    assert.equal((await stale.json()).code,'billing_revision_changed');
    const [dateAudit]=await rows("select details from pa_inquiry_audit where inquiry_id=$1 and action='billing_payment_dates_updated'",[caseId]);
    assert.equal(dateAudit.details.previous.due_date,'2026-11-30');
    assert.equal(dateAudit.details.requested.planned_date,'2026-12-08');
    assert.equal(dateAudit.details.requested.reason,'隔離検証の期日変更');
    const [actualDates]=await rows('select due_date::text,customer_planned_payment_on::text from pa_billings where inquiry_id=$1',[caseId]);
    assert.deepEqual(actualDates,{due_date:'2026-12-10',customer_planned_payment_on:'2026-12-08'});

    await click('入金を記録');
    const payment=page.getByRole('dialog',{name:'手動入金確認'});
    await click('金額を表示・入力',payment);
    await payment.getByLabel('実際の入金日').fill('2026-11-05');
    await payment.getByLabel('確認した金額（円）').fill('20000');
    await payment.getByLabel('入金方法').selectOption('other');
    await payment.getByLabel('確認メモ').fill('隔離ブラウザでその他の入金を確認');
    await click('入金のみ記録',payment);
    await click('誤登録を訂正');
    const correction=page.getByRole('dialog',{name:'入金記録の訂正'});
    const [partial]=await rows("select id from pa_payment_records where inquiry_id=$1 and payment_method='other'",[caseId]);
    await click('金額を表示・入力',correction);
    await correction.getByLabel('対象記録').selectOption(partial.id);
    await correction.getByLabel('訂正差額（減額はマイナス）').fill('-3000');
    await correction.getByLabel('訂正理由').fill('隔離ブラウザで入金額の誤入力を訂正');
    const refreshed=page.waitForResponse(response=>response.url()===caseRead&&response.status()===200&&
      response.json().then(data=>Number(data.result.summary.balance_minor)===83000));
    await click('追記で訂正',correction);
    await refreshed;
    await correction.waitFor({state:'hidden'});
    await page.locator('#commercial-actions-host').getByText('残額：',{exact:true}).waitFor();
    await listCase.getByText(/残額あり/u).waitFor();
    const corrected=await getCase();
    assert.equal(Number(corrected.summary.paid_minor),27000);
    assert.equal(Number(corrected.summary.balance_minor),83000);
    const invoice=page.locator('#invoice-commercial');
    await invoice.getByText('有効入金額',{exact:true}).waitFor();
    assert.doesNotMatch(await invoice.innerText(),/27,000|83,000/u);
    await click('この画面の金額を表示');
    await invoice.getByText(/83,000/u).waitFor();
    await page.locator('#commercial-actions-host p').filter({hasText:/残額：.*83,000/u}).waitFor();
  }
  await click('案件完了を確認');
  const close = page.getByRole('dialog', { name: '入金確認と案件完了', exact: true });
  await click('金額を表示・入力', close);
  await close.getByLabel('実際の追加入金日').fill('2026-11-12');
  if(multiplePayments)assert.equal(await close.getByLabel('今回確認した金額（円）').inputValue(),'83000');
  await close.getByLabel('入金方法').selectOption('cash');
  await close.getByLabel('確認メモ').fill('隔離ブラウザで現金の入金を確認');
  await click('全条件を確認して完了', close);
  const closed = page.locator('#head-state').filter({ hasText: /^入金確認済みで完了$/u });
  await closed.waitFor();
  await page.reload();
  await closed.waitFor();
  await page.locator('#toggle-filters').click();
  await page.locator('#filter').selectOption('completed');
  await listCase.getByText(/残額なし/u).waitFor();
  assert.equal(Number((await getCase()).summary.balance_minor),0);
  const [billing] = await rows('select invoice_policy,state from pa_billings where inquiry_id=$1', [caseId]);
  assert.equal(billing.invoice_policy, separateInvoice ? 'separate_pdf' : 'no_separate_invoice');
  assert.equal(billing.state, 'paid');
  assert.equal((await rows('select status from pa_inquiries where id=$1', [caseId]))[0].status, 'closed');
  const recorded=await rows('select payment_method,payment_date,amount from pa_payment_records where inquiry_id=$1 order by payment_date',[caseId]);
  assert.deepEqual(recorded.map(row=>[row.payment_method,Number(row.amount)]),
    multiplePayments?[['bank_transfer',10000],['other',20000],['cash',83000]]:[['cash',110000]]);
  if(multiplePayments){
    const [correction]=await rows('select delta_minor,reason from pa_payment_adjustments where inquiry_id=$1',[caseId]);
    assert.equal(Number(correction.delta_minor),-3000);
    assert.match(correction.reason,/誤入力を訂正/);
  }
  const testReopen=process.argv.includes('--paui114-reopen');
  if(testReopen){
    const savedSchedule=process.argv.includes('--paui114-reopen-scheduled');
    if(savedSchedule){
      const [delivery]=await rows(`insert into pa_email_deliveries(
        inquiry_id,message_type,dedupe_key,recipient,subject,body,status,sent_at,gmail_message_id
      ) values($1,'schedule_result_confirmed',$2,'fixture@example.invalid','隔離日程確認','合成通知の原文','sent',now(),'fixture-schedule-proof')
      returning id`,[caseId,'fixture-reopen-schedule-'+caseId]);
      await rows('update pa_inquiries set schedule_result_delivery_id=$2 where id=$1',[caseId,delivery.id]);
    }
    await assert.rejects(rows("update pa_inquiries set status='reviewing' where id=$1",[caseId]),/paid case cannot be reopened/);
    const before=await getCase();
    const input={action:'reopen_paid_case',case_id:caseId,billing_id:before.summary.billing_id,
      expected_revision:before.state.revision,operation_id:randomUUID(),reason:'隔離試験の入金訂正'};
    assert.equal((await transact(input,'not-the-owner')).status(),401);
    const owner=process.env.PA_MAIL_OWNER_USER_ID;
    process.env.PA_MAIL_OWNER_USER_ID=randomUUID();
    try{
      assert.equal((await transact(input)).status(),401);
      assert.equal((await getCase()).can_reopen_paid_case,false);
    }finally{process.env.PA_MAIL_OWNER_USER_ID=owner;}
    assert.equal((await transact({...input,reason:'  '})).status(),400);
    const stale=await transact({...input,expected_revision:before.state.revision-1});
    assert.equal((await stale.json()).code,'billing_revision_changed');
    const foreign=await transact({...input,billing_id:randomUUID()});
    assert.equal((await foreign.json()).code,'case_reopen_not_allowed');
    assert.equal((await getCase()).summary.case_status,'closed');

    await click('請求・入金の操作');
    await click('入金訂正のため案件を再開');
    const reopen=page.getByRole('dialog',{name:'入金訂正のため案件を再開'});
    await reopen.getByLabel('再開理由').fill(input.reason);
    const saved=page.waitForResponse(response=>response.url().includes('surface=commercial')&&
      response.request().postDataJSON()?.action==='reopen_paid_case');
    await click('理由を確認して再開',reopen);
    const reopened=await saved;
    assert.equal(reopened.status(),200,await reopened.text());
    const savedInput=reopened.request().postDataJSON();
    assert.equal((await (await transact(savedInput)).json()).result.already_committed,true);
    assert.equal((await (await transact({...savedInput,reason:'理由が異なります'})).json()).code,'idempotency_payload_mismatch');
    await page.getByRole('button',{name:'誤登録を訂正',exact:true}).waitFor();
    const after=await getCase();
    assert.equal(after.summary.case_status,savedSchedule?'schedule_confirmed':'reviewing');
    assert.equal((await rows('select current_step from pa_case_progress where inquiry_id=$1',[caseId]))[0].current_step,13);
    assert.equal(after.summary.billing_state,'open');
    assert.deepEqual(after.payments,before.payments);
    assert.deepEqual(after.adjustments,before.adjustments);
    assert.equal(after.summary.accepted_contract_id,before.summary.accepted_contract_id);
    const audit=await rows("select details from pa_inquiry_audit where action='case_reopened_v5' and inquiry_id=$1",[caseId]);
    assert.equal(audit.length,1);
    assert.equal(audit[0].details.reason,input.reason);
    assert.equal(audit[0].details.payments_preserved,true);
    assert.equal(audit[0].details.contract_preserved,true);
    const notClosed=await transact({...savedInput,expected_revision:after.state.revision,operation_id:randomUUID()});
    assert.equal((await notClosed.json()).code,'case_reopen_not_allowed');
    await click('誤登録を訂正');
    const correction=page.getByRole('dialog',{name:'入金記録の訂正'});
    await click('金額を表示・入力',correction);
    await correction.getByLabel('対象記録').selectOption(after.payments.find(row=>row.payment_method==='cash').id);
    await correction.getByLabel('訂正差額（減額はマイナス）').fill('-1000');
    await correction.getByLabel('訂正理由').fill('隔離試験の再開後に現金の記録を訂正');
    const corrected=page.waitForResponse(response=>response.url()===caseRead&&response.status()===200&&
      response.json().then(data=>Number(data.result.summary.balance_minor)===1000));
    await click('追記で訂正',correction);
    await corrected;
    await click('案件完了を確認');
    await click('金額を表示・入力',close);
    assert.equal(await close.getByLabel('今回確認した金額（円）').inputValue(),'1000');
    await close.getByLabel('実際の追加入金日').fill('2026-11-13');
    await close.getByLabel('入金方法').selectOption('cash');
    await close.getByLabel('確認メモ').fill('隔離試験で訂正後の入金を再確認');
    await click('全条件を確認して完了',close);
    await closed.waitFor();
    const reclosed=await getCase();
    assert.equal(Number(reclosed.summary.balance_minor),0);
    assert.equal(reclosed.payments.length,before.payments.length+1);
    assert.equal(reclosed.adjustments.length,before.adjustments.length+1);
    assert.equal(reclosed.summary.accepted_contract_id,before.summary.accepted_contract_id);
  }
  assert.equal(sent.length, separateInvoice ? 7 : 6);
  return {
    policy: billing.invoice_policy, customerConsent: true, quoteDownloadMatches: true,
    receiptPdfDownload: true, closedAfterReload: true, commercialReadbackShared: true, reopenedInDesk:testReopen,legacyEvidencePreserved:legacyBridge,
    simulatedSends: sent.length
  };
}

async function main() {
  const fixture = await createFixture();
  const { db, actor, state } = fixture;
  const transport = caseTransport(fixture);
  const oldFetch = global.fetch;
  let failOAuth = false;
  let failFollowUpRead = false;
  let failAttachmentRead = false;
  const delayedReads=new Map();
  const armDelayedReads=caseId=>Object.fromEntries(['payments','audit'].map(name=>{
    let start,release,finish;
    const gate={started:new Promise(r=>{start=r;}),released:new Promise(r=>{release=r;}),completed:new Promise(r=>{finish=r;}),start:()=>start(),release:()=>release(),finish:()=>finish()};
    delayedReads.set(`/data/case/${caseId}/${name}`,gate);return [name,gate];
  }));
  global.fetch = (target, options) => {
    const url = new URL(target);
    if (failOAuth && url.hostname === 'oauth2.googleapis.com') {
      return Promise.resolve({ ok:false, status:503, json:async () => ({}) });
    }
    if (failFollowUpRead && url.hostname === 'gmail.googleapis.com' && url.pathname.endsWith('/messages/fixture_sent_3')) {
      return Promise.resolve({ ok:false, status:503, json:async () => ({}) });
    }
    return transport.fetchImpl(target, options);
  };
  const mailProvider = createProvider(transport.fetchImpl);
  const readonlyHandler = createReadHandler({
    key:'sb_publishable_fixture',
    provider:{...mailProvider,attachment:args=>{
      if(failAttachmentRead)throw Error('Fixture attachment read unavailable');
      return mailProvider.attachment(args);
    }},
    fetchImpl:async (target,options)=>{
      const source=new URL(target);
      assert.equal(source.origin,'https://kogbnremsouajxxsgxro.supabase.co');
      assert.equal(options.method,'GET');
      assert(['Bearer '+readonlyToken,'Bearer fixture-admin'].includes(options.headers.authorization));
      return fixture.fetchImpl('https://fixture.invalid'+source.pathname+source.search,{
        ...options,headers:{...options.headers,authorization:'Bearer fixture-admin'}
      });
    }
  });
  const syncCalls = [];
  const serverErrors = [];
  const rows = async (statement, args) => (await db.query(statement, args)).rows;
  const commercialService = createCommercialService({ fetchImpl: transport.fetchImpl });
  const commercial = createCommercialHandler({ service: commercialService });
  const contract = createContractHandler({ service: createContractService({ fetchImpl: transport.fetchImpl }) });
  const handlers = new Map([
    ['/api/pa-inquiry', publicIntake], ['/api/pa-mail', paMail],
    ['/api/pa-gmail', paGmail], ['/api/pa-contract', contract]
  ]);
  handlers.set('/api/pa-schedule-response',scheduleResponse);
  // Model the Desk's GET projections from the same isolated database.
  // Public registration, preview, dispatch and linked sync use the actual HTTP handlers.
  async function readProjection(route) {
    const [, , surface, id, detail] = route.split('/');
    if (surface === 'cases') {
      const dateFields=items=>items.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[
        key,value instanceof Date&&/(_date|_on)$/u.test(key)?value.toISOString().slice(0,10):value
      ])));
      return { cases:dateFields(await rows('select * from pa_inquiries')), progress:dateFields(await rows('select * from pa_case_progress')) };
    }
    if (surface === 'attention') return rows('select * from pa_case_mail_attention');
    if (surface === 'closed-followups') return rows('select inquiry_id,pending,unverified,reply_source_id,(dispatch_operation is not null) dispatch_locked,revision from paui139_closed_reply_action');
    if (surface === 'commercial') return commercialService.snapshot(id);
    if (surface === 'materials') return { cards: [], photos: [] };
    if (surface === 'sent-estimates') return { messages: [], unknown: [] };
    if (surface === 'mail') return rows('select * from pa_gmail_message_index where inquiry_id=$1', [id]);
    if (surface === 'mail-body') {
      const [message] = await rows(
        'select * from pa_gmail_message_index where inquiry_id=$1 and gmail_message_id=$2',
        [id, detail]
      );
      assert(message);
      const raw = state.messages.get(detail);
      const providerMessage = raw ? normalizeMessage(raw) : {};
      return {
        gmail_message_id: detail, inquiry_id: id,
        body_text: message.body_text || providerMessage.body_text || '',
        body_html: message.body_html || providerMessage.body_html || ''
      };
    }
    if (surface === 'case' && detail === 'deliveries') {
      return rows("select * from pa_email_deliveries where inquiry_id=$1 order by requested_at desc", [id]);
    }
    if (surface === 'case' && detail === 'links') {
      return rows('select * from pa_gmail_thread_links where inquiry_id=$1', [id]);
    }
    if (surface === 'case' && detail === 'mail-sync') {
      const [saved] = await rows('select state from paui041_mail_sync_state where inquiry_id=$1', [id]);
      const sync = saved?.state?.linked_sync;
      return {
        inquiry_id: id, scope: 'existing_linked_threads', complete: sync?.complete === true,
        last_success_at: sync?.checked_at || null, thread_ids: sync?.thread_ids || [],
        message_count: sync?.message_count || 0
      };
    }
    if (surface === 'case' && detail === 'attention') {
      return rows('select * from pa_case_mail_attention where inquiry_id=$1', [id]);
    }
    if (surface === 'case' && detail === 'closed-followup') {
      return rows('select inquiry_id,pending,unverified,reply_source_id,(dispatch_operation is not null) dispatch_locked,revision from paui139_closed_reply_action where inquiry_id=$1', [id]);
    }
    if (surface === 'case' && detail === 'payments') {
      return rows('select * from pa_payment_records where inquiry_id=$1', [id]);
    }
    if (surface === 'case' && detail === 'audit') {
      return rows('select occurred_at,action,details from pa_inquiry_audit where inquiry_id=$1 order by occurred_at desc', [id]);
    }
    if (surface === 'case' && detail === 'tokens') {
      return rows('select id,issued_at,expires_at,revoked_at,answered_at from pa_schedule_tokens where inquiry_id=$1 order by issued_at desc,id desc',[id]);
    }
    if (surface === 'case' && detail === 'responses') {
      return rows('select * from pa_schedule_responses where inquiry_id=$1 order by submitted_at desc',[id]);
    }
    if (surface === 'mail-candidates') return { candidates: [], matching_case_count: 1 };
    return [];
  }
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    try {
      if(url.pathname==='/fixture-manual-intake'&&process.argv.includes('--paui137-manual-commerce')){
        const columns=['id','customer_name','email','organization_name','phone','event_name','venue','event_time','request_summary','event_date','case_type','received_at','submission_source','status'];
        if(request.method==='POST'){
          const chunks=[];for await(const chunk of request)chunks.push(chunk);
          const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          assert.deepEqual(Object.keys(input).sort(),[...columns].sort());assert.equal(input.submission_source,'manual');assert.equal(input.email,null);
          await db.transaction(async tx=>{await tx.exec('set local role authenticated');await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[actor]);await tx.query(`insert into pa_inquiries (${columns.join(',')}) values (${columns.map((_,i)=>'$'+(i+1)).join(',')})`,columns.map(k=>input[k]));});
          return jsonAdapter(response).json({data:null,error:null});
        }
        const [item]=await rows('select id,inquiry_number,created_by,submission_source,deleted_at from pa_inquiries where id=$1',[url.searchParams.get('id')]);
        return jsonAdapter(response).json({data:item||null,error:null});
      }
      if(url.pathname==='/fixture-schedule-admin'&&process.argv.includes('--paui114-scheduling')){
        const chunks=[];
        for await(const chunk of request)chunks.push(chunk);
        const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        try{
          const [entry]=await rows('select public.paui114_manage_schedule_link($1,$2,$3,$4,$5,$6,$7) as result',
            [data.p_case,data.p_expected_revision,data.p_expected_token,data.p_action,
              data.p_public_fields?JSON.stringify(data.p_public_fields):null,data.p_token,data.p_expires_at]);
          return jsonAdapter(response).json({ok:true,result:entry.result});
        }catch(error){return jsonAdapter(response).status(400).json({ok:false,code:error.message});}
      }
      const handler = url.pathname === '/api/pa-mail' && url.searchParams.get('surface') === 'commercial'
        ? commercial : handlers.get(url.pathname);
      if (handler) {
        if(request.method==='POST'){
          const chunks = [];
          for await (const chunk of request) chunks.push(chunk);
          request.body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        }
        if(handler===commercial&&request.method==='GET'&&request.headers.authorization==='Bearer '+readonlyToken){
          request.headers.authorization='Bearer fixture-admin';
        }
        if (handler === paGmail) syncCalls.push(request.body);
        return await handler(request, jsonAdapter(response));
      }
      if (url.pathname === '/api/pa-workspace-read') {
        assert.equal(request.method, 'GET');
        const workspacePath=url.searchParams.get('path');
        if(workspacePath?.startsWith('/data/document/')){
          const [, , , caseId, documentId]=workspacePath.split('/');
          const file=await commercialService.document(caseId,documentId);
          response.writeHead(200,{'content-type':file.mime_type});
          return response.end(file.bytes);
        }
        if(/^\/data\/mail-(?:intake-)?attachment(?:-download)?\//.test(workspacePath||'')){
          if(request.headers.authorization==='Bearer fixture-admin')request.headers.authorization='Bearer '+readonlyToken;
          return readonlyHandler(request,response);
        }
        if(intakeReplyWidth&&workspacePath?.startsWith('/data/mail-intake-reply/')){
          return readonlyHandler(request,response);
        }
        const auth=request.headers.authorization;
        assert(auth==='Bearer fixture-admin'||(intakeReplyWidth||intakeHistoryWidth)&&auth==='Bearer '+readonlyToken);
        const gate=delayedReads.get(workspacePath),result=await readProjection(workspacePath);
        if(gate){delayedReads.delete(workspacePath);gate.snapshot=result;gate.start();await gate.released;gate.finish();if(workspacePath.endsWith('/audit'))return jsonAdapter(response).status(503).json({ok:false,code:'fixture_delayed_read_failed'});}
        return jsonAdapter(response).json({ ok: true, result });
      }
      const pdfAsset = /^\/pdfjs\/(pdf(?:\.worker)?\.min\.mjs)$/u.exec(url.pathname);
      const file = pdfAsset ? path.join(root,'node_modules/pdfjs-dist/legacy/build',pdfAsset[1])
        : path.resolve(root, '.' + decodeURIComponent(url.pathname));
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        response.writeHead(404); return response.end();
      }
      response.writeHead(200, { 'Content-Type': (types[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8' });
      fs.createReadStream(file).pipe(response);
    } catch (error) {
      serverErrors.push(error.message);
      response.writeHead(500); response.end(String(error.message));
    }
  });
  let browser;
  try {
    // The isolated REST adapter represents the server's service role.
    await installCommercialMigrations(db);
    if(!process.argv.includes('--paui133'))await db.exec(fs.readFileSync(path.join(root,'supabase/migrations/20261210191538_paui133_payment_basis.sql'),'utf8'));
    if(process.argv.includes('--paui133'))for(const name of ['20261210191538_paui133_payment_basis.sql','20261210195309_paui133_invoice_mail.sql','20261210230214_paui134_invoice_payment_dates.sql','20261211090000_paui132_confirmation_attachments.sql','20261211091000_paui132_issue_confirmation.sql','20261211092000_paui132_claim_confirmation.sql','20261211100000_paui132_signed_changes.sql','20261211114000_paui132_estimate_composer_outbox.sql','20261215030000_paui164_issue_confirmation.sql','20261215031000_paui164_contract_accept.sql'])
      await db.exec(fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8'));
    await db.exec(fs.readFileSync(path.join(root,'supabase/migrations/20261213100000_paui139_closed_reply_action.sql'),'utf8'));
    await db.exec(fs.readFileSync(path.join(root,'supabase/migrations/20261213121000_paui143_reply_completion_guard.sql'),'utf8'));
    const [acl]=(await db.query(`select
      has_table_privilege('anon','public.paui114_desk_commercial_summary','SELECT') as anon,
      has_table_privilege('authenticated','public.paui114_desk_commercial_summary','SELECT') as authenticated,
      has_table_privilege('service_role','public.paui114_desk_commercial_summary','SELECT') as service`)).rows;
    assert.deepEqual(acl,{anon:false,authenticated:false,service:true});
    await db.exec('set role service_role; select inquiry_id from public.paui114_desk_commercial_summary; reset role');
    const [reopenAcl]=(await db.query(`select
      has_function_privilege('anon','public.paui114_reopen_paid_case(uuid,uuid,uuid,bigint,uuid,text)','EXECUTE') as anon,
      has_function_privilege('authenticated','public.paui114_reopen_paid_case(uuid,uuid,uuid,bigint,uuid,text)','EXECUTE') as authenticated,
      has_function_privilege('service_role','public.paui114_reopen_paid_case(uuid,uuid,uuid,bigint,uuid,text)','EXECUTE') as service`)).rows;
    assert.deepEqual(reopenAcl,{anon:false,authenticated:false,service:true});
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    Object.assign(process.env, {
      ALLOWED_ORIGINS: origin, PA_PUBLIC_ORIGIN: origin, PA_MAIL_ADAPTER: 'gmail',
      PA_COMMERCIAL_OUTBOX_KEY: '88'.repeat(32), PA_MAIL_OWNER_USER_ID:actor
    });
    browser = await chromium.launch({
      headless: true, ...(process.env.PA_CHROME_EXECUTABLE ? { executablePath: process.env.PA_CHROME_EXECUTABLE } : {})
    });
    const context = await browser.newContext({ locale:'ja-JP', viewport: { width: intakeDraftWidth || intakeFormWidth || intakeHistoryWidth || intakeReplyWidth || 1440,
      height:scale200?450:900 },deviceScaleFactor:scale200?2:1 });
    const summaryRead=origin+'/api/pa-mail?surface=commercial&view=summary';
    assert.equal((await context.request.get(summaryRead)).status(),401);
    assert.equal((await context.request.get(summaryRead+'&view=summary',{
      headers:{authorization:'Bearer fixture-admin'}
    })).status(),400);
    await context.route('**/*', route =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    for(const asset of ['ara-tech-logo-horizontal-white.png','ara-tech-logo-horizontal-black.png','ara-tech-line-official-qr.png']){
      await context.route('https://ara-tech.cc/img/'+asset,route=>route.fulfill({path:path.join(root,'img',asset),contentType:'image/png'}));
    }
    let syntheticAgenda=[];
    await context.route(origin + '/pa-ui/js/integration.mjs', route => route.fulfill({
      contentType: 'text/javascript',
      body: `
        import {manualIntakeRequest} from './manual-intake.mjs';
        const readonly=${Boolean(intakeReplyWidth)}&&new URL(location.href).searchParams.get('mail-view')==='readonly';
        const session={user:{id:${JSON.stringify(actor)}},access_token:readonly?'${readonlyToken}':'fixture-admin',expires_at:9999999999};
        let signedIn=true;
        export const workspaceAuth={restore:async()=>signedIn?session:null,current:async()=>signedIn?session:null,
          login:async()=>{signedIn=true;return session;},
          subscribe:handler=>{window.endFixtureSession=()=>{signedIn=false;handler('SIGNED_OUT',null);};}};
        export const readAppointments=async()=>${JSON.stringify(syntheticAgenda)};
        export function readUrl(p){
          if(p==='/data/desk-commercial-summary')return '/api/pa-mail?surface=commercial&view=summary';
          if(p.startsWith('/data/desk-commercial-case/'))return '/api/pa-mail?surface=commercial&view=case&case_id='+p.split('/').at(-1);
          if(p.startsWith('/data/sent-commercial/')){
            const [caseId,jobId,index]=p.split('/').slice(3);
            return '/api/pa-mail?'+new URLSearchParams({surface:'commercial',view:'sent-commercial',case_id:caseId,job_id:jobId,...(index!==undefined&&{attachment:index})});
          }
          if(p.startsWith('/data/archived-confirmation/')){
            const [caseId,offerId,version,copy]=p.split('/').slice(3);
            return '/api/pa-mail?'+new URLSearchParams({surface:'commercial',view:'archived-confirmation',case_id:caseId,offer_id:offerId,version,copy});
          }
          return '/api/pa-workspace-read?path='+encodeURIComponent(p);
        }
        export async function updateScheduleLink({ownerId,stillCurrent,input}){
          if(ownerId!==session.user.id||!stillCurrent())throw Error('login_required');
          const data=await (await fetch('/fixture-schedule-admin',{method:'POST',body:JSON.stringify(input)})).json();
          if(!data.ok)throw Error(data.code);
          return data.result;
        }
        export function requestManualIntake(input){
          if(input.ownerId!==session.user.id)throw Error('login_required');
          const query={insert(payload){this.payload=payload;return this;},select(){return this;},eq(field,id){if(field!=='id')throw Error('invalid_filter');this.id=id;return this;},abortSignal(signal){this.signal=signal;return this.payload?fetch('/fixture-manual-intake',{method:'POST',body:JSON.stringify(this.payload),signal}).then(r=>r.json()):this;},maybeSingle(){return fetch('/fixture-manual-intake?id='+encodeURIComponent(this.id),{signal:this.signal}).then(r=>r.json());}};
          return manualIntakeRequest({from(table){if(table!=='pa_inquiries')throw Error('invalid_table');return query;}},input);
        }
        export const legacyUrl=id=>'/pa-admin-legacy.html?case='+encodeURIComponent(id);
      `
    }));
    const page = await context.newPage();
    const pageErrors = [];
    const attachmentReadErrors = [];
    page.on('response',async response=>{
      if(intakeHistoryWidth&&response.status()>=400&&/mail-(?:intake-)?attachment/.test(response.url())){
        attachmentReadErrors.push({status:response.status(),code:(await response.json().catch(()=>null))?.code});
      }
    });
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('response', async response => {
      if (response.status() < 400 || !response.url().includes('surface=commercial')) return;
      const data = await response.json().catch(() => ({}));
      console.error('Commercial response', response.request().postDataJSON()?.action, response.status(), data.code || '');
    });
    page.setDefaultTimeout(10000);
    if(process.argv.includes('--paui137-manual-commerce')){
      await page.goto(origin+'/pa-admin.html');await page.getByRole('button',{name:'＋ 新規'}).click();
      const manual=page.getByRole('dialog',{name:'問い合わせを手入力'});
      await manual.getByLabel('案件種別').selectOption('PA_EVENT');await manual.getByLabel('お客様名・担当者名').fill('合成の手動依頼');await manual.getByLabel('イベント名').fill('合成の手動案件');
      if(!process.argv.includes('--paui137-missing-venue'))await manual.getByLabel('会場',{exact:true}).fill('合成の会場');
      await manual.getByLabel('依頼概要').fill('合成の音響業務');
      if(!process.argv.includes('--paui137-missing-date'))await manual.getByLabel('開催希望日').fill('2027-01-20');
      await manual.getByRole('button',{name:'問い合わせを登録'}).click();await manual.waitFor({state:'hidden'});
      await page.waitForURL(url=>Boolean(url.searchParams.get('case')));const caseId=new URL(page.url()).searchParams.get('case');
      const [inquiry]=await rows('select id,email,case_type,submission_source from pa_inquiries where id=$1',[caseId]);
      assert.equal(inquiry.email,null);assert.equal(inquiry.case_type,'PA_EVENT');assert.equal(inquiry.submission_source,'manual');
      if(!process.argv.includes('--paui137-missing-date')){
        await page.getByLabel('開催日 2027-01-20').waitFor();
        assert(!(await page.locator('#case-list').innerText()).includes('NaN'));
      }
      assert.equal((await rows('select count(*)::int n from pa_gmail_thread_links where inquiry_id=$1',[caseId]))[0].n,0);assert.equal(transport.sent.length,0);
      const desk=await commercialService.deskCase(caseId);
      if(process.argv.includes('--paui137-missing-date')||process.argv.includes('--paui137-missing-venue')){
        if(process.argv.includes('--paui137-missing-date')){assert.equal(desk.confirmation_preflight.event_date,null);assert.equal(desk.confirmation_preflight.payment_due_date,null);}
        await page.getByRole('button',{name:'見積・正式受注',exact:true}).click();
        await page.getByRole('button',{name:'見積を選ぶ',exact:true}).click();
        const composer=page.locator('.pa-order-editor'),pdf=await PDFDocument.create();pdf.addPage().drawText('Synthetic quote');
        await composer.getByLabel('見積PDF原本').setInputFiles({name:'合成見積.pdf',mimeType:'application/pdf',buffer:Buffer.from(await pdf.save())});
        await composer.locator('[data-amount-status]').getByText(/金額を一つに特定できません/u).waitFor();
        await composer.getByLabel('税込見積金額（円）').fill('110000');
        await composer.getByRole('button',{name:'見積原本を登録'}).click();await composer.getByText('見積原本を登録しました。メールの編集を続けてください。').waitFor();
        const estimatePreview=await page.evaluate(async({caseId,recipient})=>{const r=await fetch('/api/pa-mail?surface=commercial',{method:'POST',headers:{authorization:'Bearer fixture-admin','content-type':'application/json'},body:JSON.stringify({action:'estimate_draft_preview',case_id:caseId,recipient,subject:'合成見積',body:'合成内容',attachments:[]})});return {status:r.status,body:await r.json()};},{caseId,recipient:email});
        assert.equal(estimatePreview.status,200,JSON.stringify(estimatePreview.body));
        await page.getByLabel('契約区分').selectOption('PA_EVENT');
        await composer.getByLabel('To',{exact:true}).fill(email);await composer.getByLabel('件名',{exact:true}).fill('合成の確認');
        await composer.getByRole('button',{name:'送信内容を確認'}).click();
        await composer.getByText('正式受注確認には、案件名・開催日・会場・依頼概要・担当者の入力が必要です。案件の基本情報を確認してください。').waitFor();
        assert.equal(await composer.getByRole('button',{name:'確認した内容で送信する'}).isVisible(),false);assert.equal(transport.sent.length,0);
        assert.equal((await rows('select count(*)::int n from pa_contract_offers where inquiry_id=$1',[caseId]))[0].n,0);
        assert.equal((await rows('select count(*)::int n from pa_commercial_outbox where inquiry_id=$1',[caseId]))[0].n,0);
        assert.deepEqual(serverErrors,[]);assert.deepEqual(pageErrors,[]);console.log('Manual case with incomplete details remains readable and rejects confirmation preview without sending: PASS');return;
      }
      const flow=await runCommerce133({page,browser,origin,inquiry,rows,sent:transport.sent,armDelayedReads,separateInvoice:true});
      assert.deepEqual(serverErrors,[]);assert.deepEqual(pageErrors,[]);console.log(JSON.stringify({manualIntake:true,noEmailAtRegistration:true,commerce:flow,realSends:0,productionWrites:0}));return;
    }
    await page.goto(origin + '/pa-inquiry.html');
    await fillIntake(page);
    const submission = page.waitForResponse(response => response.url() === origin + '/api/pa-inquiry');
    await page.getByRole('button', { name: 'この内容で送信する' }).click();
    assert.equal((await submission).status(), 200);
    await page.locator('#receipt-number').waitFor();
    const receiptText = await page.locator('#receipt-number').innerText();
    const inquiryNumber = /PA-\d{8}-\d{5}/u.exec(receiptText)?.[0];
    assert(inquiryNumber, receiptText);
    assert.match(await page.locator('#pa-receipt-status').innerText(), /受付確認メールを送信しました/u);
    assert.equal(new URL(page.url()).search, '');
    assert.deepEqual(transport.sent.map(message => message.recipient).sort(), [state.mailbox, email].sort());
    const [inquiry] = await rows('select id, email, case_type from pa_inquiries where inquiry_number=$1', [inquiryNumber]);
    if(process.env.PAUI192_EVIDENCE_DIR)syntheticAgenda=['機材納品','イベント本番','機材回収'].map((title,i)=>({
      title,id:randomUUID(),inquiry_id:inquiry.id,appointment_date:'2026-12-'+(25+i),start_time:i===1?'15:10':null,end_time:i===1?'17:00':null
    }));
    assert.equal(inquiry.email, email);
    assert.equal(inquiry.case_type, 'PA_EVENT');
    if(process.argv.includes('--paui114-scheduling')){
      await page.goto(origin+'/pa-admin.html?case='+inquiry.id+'&tab=schedule');
      const issue=page.getByRole('button',{name:'日程調整リンクを発行',exact:true});
      await issue.click();
      const editor=page.getByRole('dialog',{name:'日程調整リンクを発行',exact:true});
      await editor.getByLabel('公開するイベント名').fill('隔離試験の公開催事');
      await editor.getByLabel('開催希望日').fill('2027-01-15');
      await editor.getByLabel('公開する会場').fill('隔離試験会場');
      await editor.getByLabel('お客様に確認する条件').fill('隔離試験の公開条件');
      const posting=page.waitForResponse(response=>response.url()===origin+'/fixture-schedule-admin');
      await editor.getByRole('button',{name:'リンクを発行する'}).click();
      const issued=await posting;
      assert.equal(issued.status(),200);
      const command=issued.request().postDataJSON();
      const urlInput=page.getByLabel('発行した専用リンク');
      const link=new URL(await urlInput.inputValue());
      const rawToken=link.searchParams.get('token');
      assert(rawToken&&rawToken===command.p_token);
      const [publicCase]=await rows('select * from public.get_pa_schedule_case($1)',[rawToken]);
      assert.equal(publicCase.access_state,'valid');
      assert.equal(publicCase.event_name,'隔離試験の公開催事');
      assert.equal(publicCase.conditions,'隔離試験の公開条件');
      const replay=await page.request.post(origin+'/fixture-schedule-admin',{data:{...command,p_token:'Y'.repeat(43)}});
      assert.equal((await replay.json()).code,'schedule_link_changed');
      await page.getByRole('button',{name:'日程調整リンクを再発行',exact:true}).click();
      const reissued=page.waitForResponse(response=>response.url()===origin+'/fixture-schedule-admin');
      await editor.getByRole('button',{name:'リンクを発行する'}).click();
      const second=await reissued;
      assert.equal(second.status(),200,second.status()===200?'':await second.text());
      await editor.waitFor({state:'hidden'});
      const replacement=new URL(await urlInput.inputValue()).searchParams.get('token');
      assert(replacement&&replacement!==rawToken);
      assert.equal((await rows('select access_state from public.get_pa_schedule_case($1)',[rawToken]))[0].access_state,'invalid');
      assert.equal((await rows('select access_state from public.get_pa_schedule_case($1)',[replacement]))[0].access_state,'valid');
      await page.getByRole('button',{name:'日程案内を送る',exact:true}).click();
      const mailDraft=page.getByRole('dialog',{name:'日程調整のご案内',exact:true});
      const previewing=page.waitForResponse(response=>response.url()===origin+'/api/pa-mail'&&
        response.request().postDataJSON()?.action==='preview_schedule_mail');
      await mailDraft.getByRole('button',{name:'送信内容を確認'}).click();
      const previewResponse=await previewing;
      assert.equal(previewResponse.status(),200);
      const signed=await previewResponse.json();
      const sendInput={...previewResponse.request().postDataJSON(),action:'send_confirmed_schedule_mail',
        confirmation_token:signed.confirmation_token};
      const directSend=(data)=>page.request.post(origin+'/api/pa-mail',{data,headers:{origin,authorization:'Bearer fixture-admin'}});
      assert.equal((await (await directSend({...sendInput,subject:sendInput.subject+' 変更'})).json()).code,'invalid_confirmation');
      assert.equal((await (await directSend({...sendInput,confirmation_token:undefined})).json()).code,'invalid_confirmation');
      assert.equal(transport.sent.length,2);
      const mailPreview=page.getByRole('dialog',{name:'日程調整のご案内の送信前プレビュー',exact:true});
      const sendButton=mailPreview.getByRole('button',{name:'確認した内容で送信する'});
      assert.equal(await sendButton.isDisabled(),true);
      await mailPreview.getByRole('button',{name:'本文を表示',exact:true}).click();
      assert.equal(await mailPreview.locator('iframe').getAttribute('sandbox'),'');
      await sendButton.click();
      await page.getByText('Gmailへの送達記録を確認しました。',{exact:true}).waitFor();
      const repeat=await directSend(sendInput);
      assert.equal(repeat.status(),200);
      assert.equal(transport.sent.length,3);
      await page.reload();
      await page.getByText('有効（保存済み状態）',{exact:true}).waitFor();
      assert.equal(await urlInput.count(),0);
      await page.getByRole('button',{name:'日程調整リンクを失効',exact:true}).click();
      const revoke=page.getByRole('dialog',{name:'日程調整リンクを失効',exact:true});
      await revoke.getByRole('button',{name:'リンクを失効する'}).click();
      await page.getByText('日程調整リンクを失効しました。',{exact:true}).waitFor();
      const [closedLink]=await rows('select * from public.get_pa_schedule_case($1)',[replacement]);
      assert.equal(closedLink.access_state,'invalid');
      assert.equal((await rows('select count(*)::int as count from pa_schedule_tokens where inquiry_id=$1',[inquiry.id]))[0].count,2);
      assert.equal(transport.sent.length,3);
      await issue.click();
      await editor.getByRole('button',{name:'リンクを発行する'}).click();
      await editor.waitFor({state:'hidden'});
      const answeredToken=new URL(await urlInput.inputValue()).searchParams.get('token');
      const response=await page.request.post(origin+'/api/pa-schedule-response',{headers:{origin},data:{
        token:answeredToken,submission_key:randomUUID(),response:{
          respondent_name:'隔離試験の申込者',email,phone:'00000000000',relationship:'organizer',authority:'yes',decision:'agree',
          confirmation_name:'隔離試験の申込者',terms_version:'ARA-20260723-002',
          agreements:['not-secured','adjustment-starts','completion-notice','schedule-fee','cancellation-fee','no-fee-if-unsecured','authorized']
        }
      }});
      assert.equal(response.status(),200,await response.text());
      assert.equal((await response.json()).result,'accepted');
      await page.reload();
      const unavailable=process.argv.includes('--paui114-scheduling-unavailable');
      const outcome=unavailable?'schedule_unavailable':'schedule_confirmed';
      const notice=unavailable?'日程を確保できない場合のご連絡':'日程確保のご連絡';
      await page.getByRole('button',{name:unavailable?'日程確保不可を知らせる':'日程確保を知らせる',exact:true}).click();
      const resultDraft=page.getByRole('dialog',{name:notice,exact:true});
      await resultDraft.getByRole('button',{name:'送信内容を確認',exact:true}).click();
      const resultPreview=page.getByRole('dialog',{name:notice+'の送信前プレビュー',exact:true});
      await resultPreview.getByRole('button',{name:'本文を表示',exact:true}).click();
      const confirming=page.waitForResponse(event=>event.url()===origin+'/api/pa-mail'&&
        event.request().postDataJSON()?.action==='send_confirmed_schedule_result');
      await resultPreview.getByRole('button',{name:'確認した内容で送信する',exact:true}).click();
      const confirmationResponse=await confirming;
      const confirmationResult=await confirmationResponse.json();
      assert.equal(confirmationResponse.status(),200,confirmationResult.code);
      assert.equal(confirmationResult.case_state?.result_status,outcome,confirmationResult.code);
      await page.getByText('Gmailへの送達記録を確認しました。',{exact:true}).waitFor();
      const [confirmed]=await rows('select status,schedule_result_delivery_id from pa_inquiries where id=$1',[inquiry.id]);
      assert.equal(confirmed.status,outcome);
      const [resultDelivery]=await rows('select message_type,status from pa_email_deliveries where id=$1',[confirmed.schedule_result_delivery_id]);
      assert.deepEqual(resultDelivery,{message_type:unavailable?'schedule_result_unavailable':'schedule_result_confirmed',status:'sent'});
      assert.equal(transport.sent.length,6);
      assert.deepEqual(serverErrors,[]);
      assert.deepEqual(pageErrors,[]);
      console.log(JSON.stringify({scope:'PAUI114_ISOLATED_SCHEDULE_LINK',issued:true,verifiedPublicFields:true,
        staleIssueRejected:true,reissued:true,revoked:true,secretNotRestoredOnReload:true,
        signedSchedulePreview:true,confirmedScheduleMail:true,idempotentMail:true,deskResult:outcome,
        realSends:0,productionWrites:0}));
      return;
    }
    if(intakeFormWidth){
      const [beforeEdit]=await rows('select first_form_data from pa_inquiries where id=$1',[inquiry.id]);
      await db.query("update pa_inquiries set event_name='確認後に確定した催事名' where id=$1",[inquiry.id]);
      const [afterEdit]=await rows('select first_form_data from pa_inquiries where id=$1',[inquiry.id]);
      assert.deepEqual(afterEdit.first_form_data,beforeEdit.first_form_data,'current case edit must not modify intake original');
      const expectedFields={
        form_source:'PAお問い合わせフォーム',form_service:'対象外',requested_services:'PA・音響',
        event_name:eventName,event_date:'2026-11-01',event_time:'未定',event_status:'検討中',
        venue_name:'隔離検証会場',venue_address:scale200?longVenueAddress:'隔離検証住所',venue_type:'屋内',expected_attendance:'21〜50名',
        organizer_type:scale200||separateIntake?'団体・事業者':'個人',organizer_name:scale200?longOrganization:'検証担当者',
        organizer_representative:scale200||separateIntake?'検証代表者':'対象外',organizer_email:email,organizer_phone:'0000000000',
        requester_name:scale200?'検証代表者':'検証担当者',requester_organization:scale200?longOrganization:'未記入',requester_relation:'主催者本人',requester_authority:'ある',
        contact_source:'主催者と同じ',contact_name:scale200?'検証代表者':'検証担当者',contact_email:email,contact_phone:'0000000000',preferred_contact_method:'メール',
        payer_source:'連絡窓口担当者と同じ',payer_name:'未記入',payer_organization:'未記入',payer_email:'未記入',payer_phone:'未記入',invoice_name:'未記入',
        event_overview:longInquiry,estimate_notes:'未記入',questions:'未記入',confirmation_consent:'同意あり'
      };
      if(separateIntake)Object.assign(expectedFields,{requester_name:'検証依頼者',requester_organization:'検証委託先',requester_relation:'その他（委託担当）',
        contact_source:'別の担当者',contact_name:'検証連絡担当',contact_phone:'0000000001',payer_source:'その他',payer_name:'検証支払担当',
        payer_organization:'検証請求先',payer_email:'payer@example.invalid',payer_phone:'0000000002',invoice_name:'請求名義'});
      if(requesterIntake)Object.assign(expectedFields,{requester_name:'合成依頼者',requester_organization:'合成委託先',requester_relation:'その他（合成代理）',
        contact_source:'依頼者と同じ',contact_name:'合成依頼者',contact_phone:'0000000001',payer_source:'主催者と同じ'});
      if(requesterPayer)Object.assign(expectedFields,{requester_name:'合成依頼者',requester_organization:'合成委託先',requester_relation:'その他（合成代理）',payer_source:'依頼者と同じ'});
      assert.equal(Object.keys(expectedFields).length,35);
      const verifyForm=async host=>{
        const original=host.locator('[data-intake-field="event_overview"]');
        await original.waitFor();
        assert.equal(await host.locator('[data-intake-field]').count(),35);
        for(const [key,value] of Object.entries(expectedFields))assert.equal(await host.locator(`[data-intake-field="${key}"]`).textContent(),value,key);
        assert.equal(await host.locator('[data-intake-field="event_name"]').textContent(),eventName);
        assert.equal(await host.locator('[data-intake-field="event_time"]').textContent(),'未定');
        assert.equal(await original.textContent(),longInquiry);
        if(scale200){
          for(const [key,expected] of [['venue_address',longVenueAddress],['organizer_name',longOrganization]]){
            const note=host.locator('[data-intake-field="'+key+'"]');
            assert.equal(await note.textContent(),expected);
            assert.equal(await note.evaluate(node=>node.scrollWidth<=node.clientWidth+1),true);
          }
          assert.equal(await page.evaluate(()=>devicePixelRatio),2);
        }
        const layout=await original.evaluate(node=>{
          const style=getComputedStyle(node);
          return {whiteSpace:style.whiteSpace,fontSize:parseFloat(style.fontSize),
            hasHorizontalOverflow:node.scrollWidth>node.clientWidth+1};
        });
        assert.deepEqual(layout,{whiteSpace:'pre-wrap',fontSize:15,hasHorizontalOverflow:false});
      };
      await page.goto(origin+'/pa-admin.html?case='+inquiry.id+'&tab=overview');
      await page.locator('[data-original-inquiry] summary').click();
      await verifyForm(page.locator('[data-original-inquiry]'));
      assert(await page.getByText('確認後に確定した催事名',{exact:true}).count()>0);
      if(scale200){
        await page.locator('[data-tab=conversation]').focus();
        await page.keyboard.press('Enter');
      }else await page.goto(origin+'/pa-admin.html?case='+inquiry.id+'&tab=conversation');
      await verifyForm(page.locator('[data-timeline-kind="form"]'));
      assert.deepEqual(pageErrors,[]);
      assert.deepEqual(serverErrors,[]);
      console.log(JSON.stringify({scope:'PAUI114_ISOLATED_INQUIRY_FORM',width:intakeFormWidth,fields:35,
        originalAndCurrentSeparated:true,longTextAndLineBreaks:true,realSends:0}));
      return;
    }
    const readonlyFirst = await context.newPage();
    await readonlyFirst.goto(origin + '/pa-admin.html?case=' + inquiry.id + '&tab=conversation&mail-view=readonly');
    await readonlyFirst.locator('[data-mail-sync-state="readonly"]').waitFor();
    assert.equal(await readonlyFirst.locator('[data-form-reply]').isDisabled(), true);
    assert.equal(await readonlyFirst.locator('[data-intake-preview]').count(), 0);
    await readonlyFirst.close();
    await page.goto(origin + '/pa-admin.html?case=' + inquiry.id + '&tab=conversation');
    const formCard = page.locator('[data-timeline-kind="form"]');
    await formCard.getByText(eventName, { exact: true }).waitFor();
    await formCard.getByRole('button', { name: 'お客様に返信' }).click();
    const composer = page.locator('#intake-composer-host form');
    assert.equal(await composer.locator('textarea[name=body]').inputValue(),'');
    if(intakeDraftWidth){
      const draftSubject='案件の下書き件名';
      const draftBody='初回返信の長文下書き。\n\n'+('一続きのプレビューを確認します。\n'.repeat(49))+'初回返信の文末です。';
      const testFile={name:'保持確認.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF- fixture')};
      const openIntake=()=>page.locator('[data-intake-reply]').click();
      const preview=()=>composer.getByRole('button',{name:'プレビュー',exact:true}).click();
      const verifyDraft=async()=>{
        assert.equal(await composer.getByLabel('件名',{exact:true}).inputValue(),draftSubject);
        assert.equal(await composer.getByLabel('本文',{exact:true}).inputValue(),draftBody);
        assert.equal(await composer.locator('[data-intake-review]').isHidden(),true);
      };
      await composer.getByLabel('件名',{exact:true}).fill(draftSubject);
      await composer.getByLabel('本文',{exact:true}).fill(draftBody);
      await composer.locator('input[type=file]').setInputFiles(testFile);
      await preview();
      await composer.frameLocator('iframe').getByText('初回返信の文末です。',{exact:false}).waitFor();
      await composer.getByRole('checkbox').check();
      await page.waitForFunction(()=>{
        const frame=document.querySelector('[data-intake-review] iframe');
        return frame.clientHeight>600&&frame.contentDocument?.scrollingElement.scrollHeight<=frame.clientHeight+1;
      }).catch(async error=>{
        console.error('Intake preview geometry',await composer.locator('iframe').evaluate(frame=>({
          outer:frame.clientHeight,style:frame.style.height,root:frame.contentDocument.scrollingElement.scrollHeight,
          body:frame.contentDocument.body.getBoundingClientRect().height,overflow:getComputedStyle(frame.contentDocument.body).overflow,
          frameStyle:getComputedStyle(frame).height
        })));
        throw error;
      });
      await composer.getByRole('button',{name:'編集に戻る'}).click();
      await verifyDraft();
      await composer.getByRole('button',{name:'閉じる（下書きは保持）'}).click();
      await openIntake();
      await verifyDraft();
      await composer.getByText(testFile.name,{exact:false}).waitFor();
      await page.reload();
      await openIntake();
      await verifyDraft();
      await composer.getByText('再選択が必要',{exact:false}).waitFor();
      assert.equal(await composer.getByRole('button',{name:'プレビュー',exact:true}).isDisabled(),true);
      const pick=page.waitForEvent('filechooser');
      await composer.getByRole('button',{name:'再指定',exact:true}).click();
      await (await pick).setFiles(testFile);
      await preview();
      assert.equal(await composer.getByRole('checkbox').isChecked(),false);
      await page.locator('[data-tab=overview]').click();
      await page.locator('[data-tab=conversation]').click();
      await verifyDraft();
      await composer.getByText(testFile.name,{exact:false}).waitFor();
      await preview();
      await composer.getByRole('checkbox').check();
      await page.evaluate(()=>window.endFixtureSession());
      await page.locator('#workspace').waitFor({state:'hidden'});
      assert.equal(await composer.count(),0,'Sign-out removes private composer contents');
      const login=page.locator('#login-form');
      await login.locator('input[name=email]').fill('fixture@example.invalid');
      await login.locator('input[name=password]').fill('fixture-only');
      await login.locator('button[type=submit]').click();
      await openIntake();
      await verifyDraft();
      await composer.getByText('再選択が必要',{exact:false}).waitFor();
      assert.equal(await composer.getByRole('button',{name:'プレビュー',exact:true}).isDisabled(),true);
      assert.equal(transport.sent.length,2);
      assert.deepEqual(pageErrors,[]);
      assert.deepEqual(serverErrors,[]);
      console.log(JSON.stringify({scope:'PAUI114_ISOLATED_INTAKE_DRAFT',width:intakeDraftWidth,
        reviewUsesOuterScroll:true,attachmentsRequireReselection:true,switchAndReload:true,authLossRecoversDraft:true,realSends:0}));
      return;
    }
    await composer.getByLabel('本文', { exact: true }).fill(replyBody);
    const pdf = await PDFDocument.create();
    pdf.addPage();
    await pdf.attach(randomBytes(1024 * 1024), 'fixture.bin');
    const pdfBytes = Buffer.from(await pdf.save());
    const pdfName = 'お見積書（隔離検証）.pdf';
    const fileInput = composer.locator('input[type=file]');
    const secondBytes = Buffer.from('isolated additional attachment');
    await fileInput.setInputFiles({ name: pdfName, mimeType: 'application/pdf', buffer: pdfBytes });
    await fileInput.setInputFiles([
      { name: '補足.txt', mimeType: 'text/plain', buffer: secondBytes },
      { name: '外す.txt', mimeType: 'text/plain', buffer: Buffer.from('not sent') }
    ]);
    assert.equal(await composer.locator('[data-intake-files] li').count(), 3);
    const skin = page.locator('#desk-skin');
    const originalSkin = await skin.inputValue();
    const draftState = () => composer.evaluate(form => [
      location.href, document.querySelector('[data-tab].active').dataset.tab,
      form.querySelector('textarea[name=body]').value,
      form.querySelector('[data-intake-files]').textContent,
      window.scrollY, form.scrollTop, form.querySelector('textarea[name=body]').scrollTop
    ]);
    const beforeSkin = await draftState();
    for (const value of ['console', 'light', 'dark', originalSkin]) {
      await skin.evaluate((select, value) => {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }, value);
      assert.equal(await page.locator('html').getAttribute('data-theme'), value);
      assert.deepEqual(await draftState(), beforeSkin);
    }
    await composer.getByRole('button', { name: '外す.txt を外す' }).click();
    assert.equal(await composer.locator('[data-intake-files] li').count(), 2);
    assert.equal(await composer.evaluate(form => form.getBoundingClientRect().right <= innerWidth + 1), true);
    await composer.getByRole('button', { name: 'プレビュー' }).click();
    await composer.frameLocator('iframe').getByText(replyBody, { exact: true }).waitFor();
    await composer.locator('[data-intake-preview-files]').getByText(pdfName, { exact: false }).waitFor();
    assert.equal(await composer.locator('[data-intake-preview-files] li').count(), 2);
    assert.equal(await composer.locator('iframe').getAttribute('sandbox'), 'allow-same-origin');
    assert.equal(transport.sent.length, 2);
    await composer.getByRole('checkbox').check();
    await composer.getByRole('button', { name: '編集に戻る' }).click();
    await composer.getByLabel('本文', { exact: true }).fill(replyBody + '（編集）');
    assert.equal(await composer.locator('[data-intake-review]').isVisible(), false);
    await composer.getByLabel('本文', { exact: true }).fill(replyBody);
    await composer.getByRole('button', { name: 'プレビュー' }).click();
    await composer.getByRole('checkbox').check();
    await composer.getByRole('button', { name: '編集に戻る' }).click();
    await composer.getByRole('button', { name: '補足.txt を外す' }).click();
    assert.equal(await composer.locator('[data-intake-review]').isVisible(), false);
    await fileInput.setInputFiles({ name: '補足.txt', mimeType: 'text/plain', buffer: secondBytes });
    await composer.getByRole('button', { name: 'プレビュー' }).click();
    await composer.getByRole('checkbox').check();
    const preparationFailure = page.waitForResponse(response => response.url() === origin + '/api/pa-mail'
      && response.request().postDataJSON().action === 'send_content_hearing_confirmed');
    failOAuth = true;
    await composer.getByRole('button', { name: '確認した内容で送信する' }).click();
    assert.equal((await preparationFailure).status(), 503);
    failOAuth = false;
    await composer.getByRole('status').getByText('添付付きメールの送信準備に失敗しました。', { exact:false }).waitFor();
    assert.equal(await composer.locator('[data-intake-files] li').count(), 2);
    assert.equal(transport.sent.length, 2);
    await composer.getByRole('button', { name: 'プレビュー' }).click();
    await composer.getByRole('checkbox').check();
    const sendResponse = page.waitForResponse(response => response.url() === origin + '/api/pa-mail'
      && response.request().postDataJSON().action === 'send_content_hearing_confirmed');
    // The existing PAUI-095/098 cases exercise recovery when Gmail is
    // unavailable at first and the sent message has no attached thread yet.
    failFollowUpRead = !intakeHistoryWidth;
    await composer.evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
    const sent = await sendResponse;
    failFollowUpRead = false;
    assert.equal(sent.status(), 200, await sent.text());
    await composer.waitFor({ state: 'hidden' });
    await page.getByText('送信しました。', { exact: true }).waitFor();
    assert.equal(transport.sent.length, 3);
    const followUp = transport.sent.at(-1);
    const attachmentParts = [...followUp.mime.matchAll(/Content-Disposition: attachment;\r\n ([^\r\n]+(?:\r\n[ \t][^\r\n]+)*)\r\n\r\n([A-Za-z0-9+/=\r\n]+)(?=\r\n--)/gu)];
    assert.equal(attachmentParts.length, 2);
    for (const [part, name, original] of [[attachmentParts[0], pdfName, pdfBytes], [attachmentParts[1], '補足.txt', secondBytes]]) {
      assert.equal(decodedParameter('attachment; ' + part[1], 'filename'), name);
      assert.ok(Buffer.from(part[2], 'base64').equals(original), 'decoded attachment matches original bytes');
    }
    const [delivery] = await rows(
      "select * from pa_email_deliveries where inquiry_id=$1 and message_type='content_hearing_follow_up'",
      [inquiry.id]
    );
    assert.equal(delivery.gmail_message_id, followUp.id);
    assert.equal(delivery.gmail_thread_id, followUp.threadId);
    assert.equal(delivery.body.split('\n')[0], replyBody);
    assert.match(delivery.body, /ARA-TECH/u);
    assert.equal((await rows('select status from pa_inquiries where id=$1', [inquiry.id]))[0].status, 'waiting_customer_reply');

    if(intakeHistoryWidth){
      const card=page.locator('[data-message="' + followUp.id + '"]');
      assert.deepEqual(delivery.attachment_manifest.files.map(({filename,size,sha256})=>({filename,size,sha256})),[
        {filename:pdfName,size:pdfBytes.length,sha256:sha(pdfBytes)},
        {filename:'補足.txt',size:secondBytes.length,sha256:sha(secondBytes)}
      ]);
      assert.equal(delivery.attachment_readback_state,'verified');
      assert.deepEqual(delivery.attachment_matches,['1','2']);
      const linked = await rows('select gmail_thread_id from pa_gmail_thread_links where inquiry_id=$1', [inquiry.id]);
      assert.deepEqual(linked,[{gmail_thread_id:followUp.threadId}]);
      const verifiedCard=()=>page.waitForFunction(({messageId,deliveryId})=>{
        const cards=[...document.querySelectorAll('[data-message]')].filter(node=>node.dataset.message===messageId);
        return cards.length===1&&cards[0].querySelector('[data-intake-attachment-state]')?.textContent==='Gmail原本と照合済み'
          &&![...document.querySelectorAll('[data-delivery-id]')].some(node=>node.dataset.deliveryId===deliveryId);
      },{messageId:followUp.id,deliveryId:delivery.id}).catch(async error=>{
        error.message+=' '+JSON.stringify({attachmentReadErrors,pageErrors,serverErrors,
          intakeState:await page.locator('[data-intake-attachment-state]').allTextContents(),
          mailCards:await page.locator('[data-message]').count()});
        throw error;
      });
      await verifiedCard();
      await page.reload();
      await verifiedCard();
      await card.getByRole('button',{name:pdfName+' の拡大プレビュー'}).click();
      const pdfDialog=page.locator('dialog').filter({hasText:pdfName});
      await pdfDialog.locator('canvas[aria-label="PDF 1ページ"]').waitFor();
      await pdfDialog.getByRole('button',{name:'閉じる'}).click();
      await card.getByRole('button',{name:'補足.txt の拡大プレビュー'}).click();
      const genericDialog=page.getByRole('dialog',{name:'補足.txt'});const attachmentDownload=page.waitForEvent('download');
      await genericDialog.getByRole('link',{name:'原本をダウンロード'}).click();const obtained=await attachmentDownload;
      assert.equal(obtained.suggestedFilename(),'補足.txt');assert.deepEqual(fs.readFileSync(await obtained.path()),secondBytes);
      await genericDialog.getByRole('button',{name:'閉じる'}).click();
      failAttachmentRead=true;
      await card.getByRole('button',{name:'補足.txtを保存',exact:true}).click();
      await page.locator('#modal-content .read-error').waitFor();
      assert.equal(await card.locator('[data-intake-attachment-state]').textContent(),'Gmail原本と照合済み');
      await page.locator('#modal-close-top').click();
      failAttachmentRead=false;
      for(const [filename,bytes] of [[pdfName,pdfBytes],['補足.txt',secondBytes]]){
        const downloadEvent=page.waitForEvent('download');
        await card.getByRole('button',{name:filename+'を保存',exact:true}).click();
        const download=await downloadEvent;
        assert.equal(download.suggestedFilename(),filename);
        assert.ok(fs.readFileSync(await download.path()).equals(bytes));
      }
      const foreignCase=randomUUID();
      await rows("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status) values($1,'PA-FOREIGN-114','隔離別案件',$2,'PA_EVENT','new_inquiry')",[foreignCase,email]);
      const foreign=await context.request.get(origin+'/api/pa-workspace-read?path='+encodeURIComponent('/data/mail-intake-attachment/'+foreignCase+'/'+delivery.id+'/0'),{
        headers:{authorization:'Bearer '+readonlyToken}
      });
      assert.equal(foreign.status(),403);
      const changedPart=state.messages.get(followUp.id).payload.parts.find(part=>part.partId==='2');
      changedPart.body.data=Buffer.alloc(secondBytes.length,0x41).toString('base64url');
      const changed=await context.request.get(origin+'/api/pa-workspace-read?path='+encodeURIComponent('/data/mail-intake-attachment/'+inquiry.id+'/'+delivery.id+'/1'),{
        headers:{authorization:'Bearer '+readonlyToken}
      });
      assert.equal(changed.status(),409);
      assert.equal(transport.sent.length,3);
      assert.equal(syncCalls.some(call=>call.action==='link_intake_follow_up'),false);
      assert.deepEqual(serverErrors,[]);
      assert.deepEqual(pageErrors,[]);
      console.log(JSON.stringify({scope:'PAUI114_ISOLATED_INTAKE_HISTORY',width:intakeHistoryWidth,
        files:2,verifiedAfterReload:true,pdfPreview:true,originalDownloads:2,afterReadFailure:true,foreignCaseDenied:true,
        changedBytesRejected:true,manualLinks:0,realSends:0}));
      return;
    }
    await page.locator('[data-delivery-id="' + delivery.id + '"]').getByText(replyBody, { exact: false }).waitFor();

    if(intakeReplyWidth){
      assert([1440,390].includes(intakeReplyWidth));
      await page.setViewportSize({width:intakeReplyWidth,height:900});
      await verifyIntakeThreadReply({page,context,origin,inquiry,delivery,followUp,rows,state,transport,requests:syncCalls});
      assert.deepEqual(serverErrors,[]);
      assert.deepEqual(pageErrors,[]);
      return;
    }
    const inbound = fixture.raw('fixture_browser_customer_reply', followUp.threadId, email, incomingBody);
    inbound.internalDate = String(Date.now() + 1000);
    state.messages.set(inbound.id, inbound);
    state.threadMessages.get(followUp.threadId).push(inbound);
    assert.deepEqual(await rows('select gmail_thread_id from pa_gmail_thread_links where inquiry_id=$1', [inquiry.id]), []);
    await page.locator('[data-mail-sync-state="unlinked"]').waitFor({ timeout: 5000 });
    assert.equal(syncCalls.length, 0, 'Desk stops before calling linked-only sync when the case has no approved thread');
    assert.equal(await page.locator('[data-message="' + inbound.id + '"]').count(), 0);

    const readOnly = await context.newPage();
    await readOnly.goto(page.url() + '&mail-view=readonly');
    await readOnly.locator('[data-mail-sync-state="readonly"]').waitFor();
    const linkLabel = '初回返信のスレッドを紐付けて同期';
    assert.equal(await readOnly.getByRole('button', { name: linkLabel }).count(), 0);
    await readOnly.close();
    const command = { action: 'link_intake_follow_up', inquiry_id: inquiry.id, delivery_id: delivery.id };
    const postLink = (payload, token = 'fixture-admin') => context.request.post(origin + '/api/pa-gmail', {
      data: payload, headers: { origin, authorization: 'Bearer ' + token }
    });
    assert.equal((await postLink(command, 'not-the-owner')).status(), 401);
    assert.equal((await postLink({ ...command, delivery_id: '11111111-1111-4111-8111-111111111111' })).status(), 409);
    const providerMessage = state.messages.get(followUp.id);
    const subject = providerMessage.payload.headers.find(header => header.name === 'Subject');
    const originalSubject = subject.value;
    subject.value = '異なるメールの件名';
    await page.reload();
    await page.getByText('初回返信の紐付けを確認できませんでした。', { exact: false }).waitFor();
    assert.deepEqual(await rows('select gmail_thread_id from pa_gmail_thread_links where inquiry_id=$1', [inquiry.id]), []);
    assert.equal(syncCalls.filter(call => call.action === 'sync').length, 0);

    subject.value = originalSubject;
    // A delivery written by the old release has no attachment evidence columns populated.
    await rows('update pa_email_deliveries set attachment_manifest=null, attachment_readback_state=null, attachment_matches=null where id=$1',[delivery.id]);
    const linkRequestsBefore = syncCalls.filter(call => call.action === command.action).length;
    await page.reload();
    await page.locator('[data-mail-sync-state="success"]').waitFor({ timeout: 5000 });
    assert.equal(syncCalls.filter(call => call.action === command.action).length, linkRequestsBefore + 1);
    const persisted = await rows('select * from pa_gmail_thread_links where inquiry_id=$1', [inquiry.id]);
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].gmail_thread_id, followUp.threadId);
    assert.equal(persisted[0].conversation_role, 'primary_conversation');
    assert.equal(persisted[0].linked_by, actor);
    assert.equal((await postLink(command)).status(), 200);
    assert.deepEqual(await rows('select * from pa_gmail_thread_links where inquiry_id=$1', [inquiry.id]), persisted);
    const inboundCard = page.locator('[data-message="' + inbound.id + '"]');
    await inboundCard.waitFor({ timeout: 5000 });
    assert.match(await inboundCard.innerText(), /お客様からのメール/u);
    await inboundCard.getByText('NEW・要確認', { exact: true }).waitFor();
    await inboundCard.getByRole('button', { name: '全文を表示' }).click({ timeout: 5000 });
    await inboundCard.getByText(incomingBody, { exact: true }).waitFor({ timeout: 5000 });
    assert.equal((await rows(
      'select count(*)::int as count from pa_gmail_message_index where inquiry_id=$1 and gmail_message_id=$2',
      [inquiry.id, inbound.id]
    ))[0].count, 1);
    const outboundCard=page.locator(`[data-message="${followUp.id}"],[data-delivery-id="${delivery.id}"]`);
    assert.equal(await outboundCard.count(), 1);
    await outboundCard.getByRole('button',{name:pdfName+' の拡大プレビュー'}).click();
    const legacyPdf=page.getByRole('dialog');
    await legacyPdf.locator('canvas').waitFor();
    const [oldPdfDownload]=await Promise.all([
      page.waitForEvent('download'),
      legacyPdf.getByRole('link',{name:'原本をダウンロード'}).click()
    ]);
    assert.equal(oldPdfDownload.suggestedFilename(),pdfName);
    assert.ok(fs.readFileSync(await oldPdfDownload.path()).equals(pdfBytes));
    await legacyPdf.getByRole('button',{name:'閉じる',exact:true}).click();
    const actualSyncs = syncCalls.filter(call => call.action === 'sync');
    assert(actualSyncs.length > 0);
    assert(actualSyncs.every(call => call.linked_only && call.inquiry_id === inquiry.id));
    assert(state.network.every(call => call.host !== 'gmail.googleapis.com' || call.method === 'GET'));
    await page.reload();
    await page.locator('[data-message="' + inbound.id + '"]').waitFor();
    assert.equal(syncCalls.filter(call => call.action === command.action).length, linkRequestsBefore + 2, 'The existing link survives reload without another automatic write');
    assert.equal(await page.locator('[data-intake-reply]').count(), 0);
    assert.equal(await page.getByRole('button', { name: linkLabel }).count(), 0);
    const callCount = transport.sent.length;
    await page.locator('[data-timeline-kind="form"] [data-form-reply]').click();
    const replyForm = page.locator('.reply-composer');
    await replyForm.waitFor();
    await page.waitForFunction(expected=>document.querySelector('[data-reply-to]')?.value===expected,email);
    assert.equal(await replyForm.locator('[data-reply-body]').inputValue(), '');
    assert.equal(await replyForm.locator('[data-reply-files]').count(), 1);
    assert(await replyForm.locator('[data-reply-subject]').inputValue());
    await replyForm.locator('[data-reply-body]').fill('新しい内容の履歴確認です。');
    await page.locator('[data-timeline-kind="form"] [data-form-reply]').click();
    await page.locator('#form-reply-editing').waitFor();
    assert.equal(await replyForm.locator('[data-reply-body]').inputValue(),'新しい内容の履歴確認です。');
    await replyForm.locator('[data-reply-files]').setInputFiles({
      name:'fixture.txt',mimeType:'text/plain',buffer:Buffer.from('isolated attachment')
    });
    await replyForm.locator('[data-reply-files-list]').getByText('fixture.txt',{exact:false}).waitFor();
    await replyForm.locator('[data-reply-preview]').click();
    await replyForm.locator('[data-reply-preview-box]').waitFor();
    await replyForm.locator('[data-reply-preview-files]').getByText('fixture.txt',{exact:false}).waitFor();
    assert.equal(await replyForm.locator('[data-reply-send]').isEnabled(), false);
    assert.equal(transport.sent.length,callCount);
    await replyForm.locator('[data-reply-close]').click();
    assert.equal(transport.sent.length, 3);
    const flow = await (process.argv.includes('--paui133') ? runCommerce133 : runCommerce)({
      page, browser, origin, inquiry, rows, sent: transport.sent, armDelayedReads,
      separateInvoice: !process.argv.includes('--no-separate-invoice'),
      multiplePayments:process.argv.includes('--paui114-payments')
    });
    assert.deepEqual(serverErrors, []);
    assert.deepEqual(pageErrors, []);
    console.log(JSON.stringify({
      publicForm: true, brandedPreview: true, firstReply: true,
      historicalIntakeRecoveredAutomatically: true, historicalPdfOriginalMatches: true, receivedReplyAttention: true,
      exactDeliveryLinkedInDesk: true, mismatchAndBadAuthRejected: true,
      idempotent: true, readOnlyNoLink: true,
      singleSentCard: true, reload: true, commerce: flow, realSends: 0, productionWrites: 0
    }));
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    global.fetch = oldFetch;
    await transport.drain();
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
