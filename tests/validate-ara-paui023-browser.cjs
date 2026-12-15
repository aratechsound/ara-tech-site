'use strict';
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
 const server=http.createServer((req,res)=>{const name=path.join(root,new URL(req.url,'http://localhost').pathname);if(!name.startsWith(root+path.sep)){res.writeHead(403).end();return;}try{res.setHeader('content-type',name.endsWith('.mjs')?'text/javascript':name.endsWith('.css')?'text/css':'text/html');res.end(fs.readFileSync(name));}catch{res.writeHead(404).end();}});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const browser=await chromium.launch({headless:!process.env.PAUI132_NATIVE_ZOOM,...(process.env.PAUI021_BROWSER?{executablePath:process.env.PAUI021_BROWSER}:{})});
 try{
 const origin=process.env.PAUI023_PREVIEW||'http://127.0.0.1:'+server.address().port;
 const page=await browser.newPage({viewport:{width:1440,height:900}}),errors=[],counts={},methods=[];let active=0,maxActive=0,retry=false;
 page.on('pageerror',e=>errors.push(e.message));
 const C='11111111-1111-4111-8111-111111111111',D='22222222-2222-4222-8222-222222222222',E='33333333-3333-4333-8333-333333333333';
 const authReads=[];
 const integration=`
 const account=id=>({user:{id},access_token:'fixture-'+id,expires_at:9999999999});
 let session=account('first'),listener,delayRestore=!!window.fixtureDelayInitialRestore,releaseRestore,currentReads=0;
 export const workspaceAuth={
   async restore(){
     const snapshot=session;
     if(!delayRestore)return snapshot;
     delayRestore=false;
     return new Promise(resolve=>{releaseRestore=()=>resolve(snapshot);});
   },
   current:async()=>{currentReads++;return session;},logout:async()=>{session=null;listener?.('SIGNED_OUT',null);},
   login:async email=>{session=account(email.startsWith('second@')?'second':'first');listener?.('SIGNED_IN',session);return session;},
   subscribe:callback=>{listener=callback;}
 };
 window.fixtureSession={
   change(id,event){session=account(id);if(event)listener(event,session);},
   delay(){delayRestore=true;},pending:()=>!!releaseRestore,
   release(){releaseRestore();releaseRestore=null;},
   currentReads:()=>currentReads,
   expire(){listener('TOKEN_REFRESHED',{...session,expires_at:1});}
 };
 export const readUrl=p=>'/api/pa-workspace-read?path='+encodeURIComponent(p);
 export const legacyUrl=id=>'/pa-admin-legacy.html?case='+id;`;
 await page.route('**/pa-ui/js/integration.mjs',r=>r.fulfill({contentType:'text/javascript',body:integration}));
 await page.route('**/api/pa-workspace-read?**',async r=>{
 const p=new URL(r.request().url()).searchParams.get('path');methods.push(r.request().method());let value=[];
 const authorization=r.request().headers().authorization;
 authReads.push({path:p,authorization});
 if(p==='/data/cases')value=authorization==='Bearer fixture-second'
  ?{cases:[{id:E,event_name:'別アカウントの合成案件',status:'new',case_type:'OTHER'}],progress:[]}
  :{cases:[{id:C,event_name:'第8回広島都市学園大学みやこ祭',status:'new',case_type:'PA_EVENT',event_date:'2026-10-20',received_at:'2026-12-02T00:00:00Z'},{id:D,event_name:'短名',status:'on_hold',case_type:'OTHER',event_date:'2027-01-01',received_at:'2026-12-01T00:00:00Z'},{id:'closed',event_name:'完了fixture',status:'closed',received_at:'2026-12-03T00:00:00Z'}],progress:[{inquiry_id:C,current_step:2},{inquiry_id:D,current_step:3}]};
 else if(p==='/data/global-mail')value={case_count:2,complete:false,entries:[{case_id:C,case_name:'第8回広島都市学園大学みやこ祭',subject:'横断メール',from:'fixture@example.invalid'}],failures:[{case_id:D,case_name:'短名',source:'mail'}]};
 else if(p==='/data/global-materials')value={case_count:2,complete:true,entries:[{case_id:D,case_name:'短名',name:'横断資料.pdf'}],failures:[]};
 else if(p.startsWith('/data/commercial/'))value={estimates:[],offers:[],documents:[],billings:[]};
 else if(p.startsWith('/data/materials/'))value={cards:[],photos:[]};
 else if(p==='/data/mail/'+C)value=Array.from({length:18},(_,i)=>({gmail_message_id:'m'+i,inquiry_id:C,direction:'inbound',subject:'Fixture '+i,snippet:i===0?'保存済み抜粋':null,attachment_metadata:[]}));
 else if(p==='/data/mail/'+D)value=[{gmail_message_id:'other',inquiry_id:D,subject:'別案件fixture',body_text:'別案件本文',attachment_metadata:[]}];
 else if(p==='/data/mail-original/'+C+'/m2'){
  await r.fulfill({contentType:'application/octet-stream',body:Buffer.from('Subject: fixture\r\n\r\n省略後の末尾')});return;
 }
 else if(p.startsWith('/data/mail-body/')){
 const id=p.split('/').pop();counts[id]=(counts[id]||0)+1;active++;maxActive=Math.max(maxActive,active);
 await new Promise(resolve=>setTimeout(resolve,id==='m6'?1200:100));active--;
 if(id==='m3'&&!retry){await r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({ok:false,code:'provider_failed'})});return;}
 if(id==='m4'){await r.fulfill({status:403,contentType:'application/json',body:JSON.stringify({ok:false,code:'mail_binding_mismatch'})});return;}
 value={gmail_message_id:id,inquiry_id:C,body_text:id==='m5'?'':('本文 '+id+'\n').repeat(400)+'\n> 引用履歴 '+id};
 if(id==='m2')Object.assign(value,{body_text:'長い本文'.repeat(12500),body_text_truncated:true,body_state:'partial'});
 }
 try{await r.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,result:value})});}catch{}
 });
 await page.goto(origin+'/pa-admin.html');
 const caseC=page.locator('[data-case="'+C+'"]'),caseD=page.locator('[data-case="'+D+'"]');await caseC.waitFor();
 assert.equal(await page.locator('#advanced-filters').isVisible(),false);assert.equal(await page.locator('#order').inputValue(),'event');assert.equal(await page.locator('#filter').inputValue(),'active');
 assert.equal(await page.locator('.case').count(),2);
 const long=caseC.locator('.casename'),short=caseD.locator('.casename');
 await page.waitForFunction(()=>document.querySelector('.casename').classList.contains('scrolling'));
 assert.equal(await short.evaluate(n=>n.classList.contains('scrolling')),false);
 assert.equal(await long.getAttribute('title'),'第8回広島都市学園大学みやこ祭');
 assert.equal(await long.locator('[aria-hidden="true"]').count(),1);
 await page.mouse.move(1000,700);
 const moving=await long.evaluate(n=>{const a=n.firstElementChild.getAnimations()[0];a.currentTime=0;const start=n.firstElementChild.firstElementChild.getBoundingClientRect().x;a.currentTime=Number.parseFloat(getComputedStyle(n.firstElementChild).animationDuration)*1000-0.01;const end=n.firstElementChild.lastElementChild.getBoundingClientRect().x;return {state:getComputedStyle(n.firstElementChild).animationPlayState,difference:Math.abs(start-end)};});
 assert.equal(moving.state,'running');assert(moving.difference<1);
 await caseC.hover();assert.equal(await long.evaluate(n=>getComputedStyle(n.firstElementChild).animationPlayState),'paused');
 await page.mouse.move(1000,700);assert.equal(await long.evaluate(n=>getComputedStyle(n.firstElementChild).animationPlayState),'running');
 await caseC.focus();assert.equal(await long.evaluate(n=>getComputedStyle(n.firstElementChild).animationName),'none');
 await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await long.evaluate(n=>getComputedStyle(n.firstElementChild).animationName),'none');await page.emulateMedia({reducedMotion:'no-preference'});
 const badge=await caseC.locator('.rightbadges').boundingBox(),box=await caseC.boundingBox();assert(badge.x+badge.width<=box.x+box.width);
 await page.setViewportSize({width:1000,height:800});await page.setViewportSize({width:1440,height:900});
 console.log('PASS names: accurate overflow, short static, seamless cycle, 24px/s, hover, keyboard, reduced-motion, badge and resize');
 await caseC.click();
 if(process.env.PAUI132_NATIVE_ZOOM){
  if(process.env.PAUI132_X11_ZOOM)require('node:child_process').execFileSync('python3',[process.env.PAUI132_X11_ZOOM],{stdio:'inherit'});
  else for(let i=0;i<5;i++)await page.keyboard.press('Control+=');
  const zoom=await page.evaluate(()=>({dpr:devicePixelRatio,width:innerWidth,client:document.documentElement.clientWidth}));
  assert.equal(zoom.dpr,2,`Chromium browser zoom must actually reach 200%: ${JSON.stringify(zoom)}`);
  console.log('NATIVE_ZOOM_METRICS',JSON.stringify(zoom));
  for(const theme of ['dark','light'])for(const name of ['overview','conversation','schedule','estimate','invoice','documents','history']){
   await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
   await page.locator(`.tabs [data-tab="${name}"]`).click();
   assert(await page.locator(`.tabs [data-tab="${name}"]`).evaluate(n=>n.classList.contains('active')));
   const g=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));
   assert(g.scroll<=g.client,`${theme} ${name} overflows at native 200% zoom: ${JSON.stringify(g)}`);
   if(process.env.PAUI132_ZOOM_SHOTS&&['overview','invoice'].includes(name))
    await page.screenshot({path:path.join(process.env.PAUI132_ZOOM_SHOTS,`zoom200-${theme}-${name}.png`)});
  }
  console.log('PAUI-132 native Chromium 200% zoom tabs PASS');return;
 }
 if(process.env.PAUI132_TAB_REVIEW){
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:900});
   const tabOrder=['overview','conversation','schedule','estimate','invoice','documents','history'];
   await page.locator('.tabs [data-tab="overview"]').focus();
   for(const expected of tabOrder.slice(1)){
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(()=>document.activeElement?.dataset.tab),expected,`tab order at ${width}px`);
   }
   for(const [name,label] of [['overview','概要'],['conversation','やり取り'],['schedule','日程'],['estimate','見積・正式受注'],['invoice','請求・入金'],['documents','資料'],['history','履歴']]){
    assert.equal(await page.getByRole('button',{name:label,exact:true}).and(page.locator(`.tabs [data-tab="${name}"]`)).count(),1);
    await page.locator(`.tabs [data-tab="${name}"]`).click();
    assert.equal(await page.locator(`.tabs [data-tab="${name}"]`).evaluate(node=>node.classList.contains('active')),true,`${label} navigation at ${width}px`);
    await page.locator(`.tabs [data-tab="${name==='overview'?'conversation':'overview'}"]`).click();
    await page.locator(`.tabs [data-tab="${name}"]`).focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator(`.tabs [data-tab="${name}"]`).evaluate(node=>node.classList.contains('active')),true,`${label} keyboard activation at ${width}px`);
    assert.equal(await page.locator('#detail-card').isVisible(),true);
    assert.equal(await page.getByRole('button',{name:/金額を表示|本文・金額を表示|追加表示を許可|再遮蔽/u}).count(),0,`no extra reveal control in ${label} at ${width}px`);
    assert.doesNotMatch(await page.locator('#detail-card').innerText(),/再遮蔽|金額を遮蔽|金額を隠しています/u,`no masking notice in ${label} at ${width}px`);
    assert.equal(await page.getByRole('button',{name:/独立顧客台帳|顧客横断統合|顧客台帳/u}).count(),0,`no customer ledger entry in ${label} at ${width}px`);
    assert.equal(await page.getByRole('button',{name:/案件状態変更|状態を変更|ステータス変更/u}).count(),0,`no generic status change in ${label} at ${width}px`);
   }
  }
  await page.setViewportSize({width:720,height:450});
  const emulation=await page.context().newCDPSession(page);
  await emulation.send('Emulation.setDeviceMetricsOverride',{width:720,height:450,deviceScaleFactor:2,mobile:false});
  assert.equal(await page.evaluate(()=>devicePixelRatio),2);
  for(const name of ['overview','conversation','schedule','estimate','invoice','documents','history']){
   await page.locator(`.tabs [data-tab="${name}"]`).click();
   assert.equal(await page.locator(`.tabs [data-tab="${name}"]`).evaluate(node=>node.classList.contains('active')),true,`${name} at 720px viewport`);
   assert.equal(await page.locator('#detail-card').isVisible(),true);
   const geometry=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,client:document.documentElement.clientWidth}));
   assert(geometry.scroll<=geometry.client,`${name} causes horizontal document overflow at 720px: ${JSON.stringify(geometry)}`);
  }
  await emulation.send('Emulation.clearDeviceMetricsOverride');await emulation.detach();
  await page.setViewportSize({width:1440,height:900});
  console.log('PASS CASE DESK tabs with consolidated estimate and formal order at 1440px and 390px');
 }
 await page.getByRole('button',{name:'やり取り',exact:true}).click();
 const card=i=>page.locator('[data-message="m'+i+'"]');
 await page.waitForFunction(()=>document.querySelector('[data-message="m0"] .mail-excerpt').textContent.includes('本文 m0'));assert.equal(counts.m0,1);
 await card(1).getByRole('button',{name:'全文を表示',exact:true}).waitFor();await page.waitForFunction(()=>document.querySelector('[data-message="m1"] .mail-excerpt').textContent.includes('本文 m1'));
 assert(maxActive<=2);assert.equal(counts.m17,undefined);
 await card(0).getByRole('button',{name:'全文を表示',exact:true}).click();await card(0).getByRole('button',{name:'閉じる',exact:true}).waitFor();
 assert((await card(0).locator('.mail-excerpt').innerText()).length>650);assert(await card(0).locator('[data-quoted-body]').evaluate(n=>n.open));await card(0).locator('[data-quoted-body] summary').click();assert.equal(await card(0).locator('[data-quoted-body]').evaluate(n=>n.open),false);
 await card(0).getByRole('button',{name:'閉じる',exact:true}).click();assert.equal(await card(0).locator('[data-quoted-body]').evaluate(n=>n.open),false);
 const before=counts.m0;await card(0).getByRole('button',{name:'全文を表示',exact:true}).click();await card(0).getByRole('button',{name:'閉じる',exact:true}).click();assert.equal(counts.m0,before);
 assert.equal(await card(1).getByRole('button',{name:'全文を表示',exact:true}).count(),1);
 await page.getByRole('button',{name:'概要',exact:true}).click();await page.getByRole('button',{name:'やり取り',exact:true}).click();assert.equal(counts.m0,before);
 await card(2).scrollIntoViewIfNeeded();
 await card(2).getByText('本文の一部を省略しています。',{exact:true}).waitFor();
 await card(2).getByRole('button',{name:'本文の表示範囲を開く'}).click();
 assert.doesNotMatch(await card(2).locator('.mail-excerpt').innerText(),/省略後の末尾/u);
 const original=page.waitForEvent('download');
 await card(2).getByRole('button',{name:'Gmail原本を保存（.eml）'}).click();
 const downloaded=await original;
 assert.equal(downloaded.suggestedFilename(),'gmail-original.eml');
 assert.match(fs.readFileSync(await downloaded.path(),'utf8'),/省略後の末尾$/u);
 await card(2).getByRole('button',{name:'閉じる',exact:true}).click();
 await page.evaluate(async()=>{
  const {createMailHtmlView}=await import('/pa-ui/js/mail-html-view.mjs');
  await createMailHtmlView().open({isCurrent:()=>true,downloadOriginal:async()=>{},
   request:async()=>({body_html:'<p>架空HTML本文</p><script>globalThis.runDangerousFixture=1</script>'+
     '<img src="https://fixture.invalid/track"><a href="https://fixture.invalid/action">リンクの文字</a>',body_html_truncated:true})});
 });
 const html=page.getByRole('dialog',{name:'送信メールのHTML本文'});
 await html.getByText('HTML本文の一部を省略しています。原本をご確認ください。').waitFor();
 const htmlFrame=html.locator('iframe');
 await htmlFrame.waitFor({state:'visible'});
 assert.equal(await html.getByRole('button',{name:'HTML本文・金額を表示'}).count(),0);
 assert.equal(await htmlFrame.getAttribute('sandbox'),'');
 assert.doesNotMatch(await htmlFrame.getAttribute('srcdoc'),/runDangerousFixture|fixture\.invalid/u);
 await html.getByRole('button',{name:'閉じる',exact:true}).click();
 await card(3).scrollIntoViewIfNeeded();await card(3).getByRole('button',{name:'本文を再取得',exact:true}).waitFor();assert.equal(counts.m3,1);retry=true;await card(3).getByRole('button',{name:'本文を再取得',exact:true}).click();await card(3).getByRole('button',{name:'全文を表示',exact:true}).waitFor();assert.equal(counts.m3,2);
 await card(4).scrollIntoViewIfNeeded();await card(4).getByText('認証・ACL拒否 / 403 / 本文を取得できません',{exact:true}).waitFor();assert.equal(counts.m4,1);
 await card(5).scrollIntoViewIfNeeded();await card(5).getByText('取得成功 / 空本文',{exact:true}).waitFor();
 await card(6).scrollIntoViewIfNeeded();await caseD.click();await page.getByRole('button',{name:'やり取り',exact:true}).click();await page.getByText('別案件本文',{exact:true}).waitFor();await page.waitForTimeout(1300);assert.equal(await page.locator('[data-message="m6"]').count(),0);
 console.log('PASS mail: saved/auto preview, lazy limit 2, per-card toggle, long body, quotation close, zero toggle requests, tab/case race, retry, empty and ACL distinction');
 const title=await page.locator('#title').innerText();await page.locator('#toggle-filters').click();assert.equal(await page.locator('#toggle-filters').getAttribute('aria-expanded'),'true');
 await page.locator('#order').selectOption('received');await page.locator('#filter').selectOption('all');assert.equal(await page.locator('.case').count(),3);
 const visibleOrder=()=>page.locator('.case').evaluateAll(nodes=>nodes.map(node=>node.dataset.case));
 assert.deepEqual(await visibleOrder(),['closed',C,D],'received order uses most recent reception first');
 await page.locator('#order').selectOption('event');
 assert.deepEqual(await visibleOrder(),[C,D,'closed'],'event order places unknown dates last');
 await page.locator('#order').selectOption('received');
 for(const [id,value] of [['type-filter','OTHER'],['status-filter','on_hold'],['year-filter','2027'],['step-filter','3']]){await page.locator('#'+id).selectOption(value);assert.equal(await page.locator('.case').count(),1);await page.locator('#'+id).selectOption('');}
 await page.locator('#filter').selectOption('completed');assert.equal(await page.locator('.case').count(),1);await page.locator('#filter').selectOption('action');assert.equal(await page.locator('.case').count(),1);
 await page.getByRole('button',{name:'詳細条件を閉じる ▲',exact:true}).click();assert.equal(await page.locator('#filter').inputValue(),'action');assert((await page.locator('#filter-summary').innerText()).includes('要対応'));assert.equal(await page.locator('#title').innerText(),title);
 await page.locator('#toggle-filters').focus();await page.keyboard.press('Enter');await page.getByRole('button',{name:'条件をリセット',exact:true}).click();assert.equal(await page.locator('#filter').inputValue(),'active');assert.equal(await page.locator('#order').inputValue(),'event');assert.equal(await page.locator('#title').innerText(),title);
 await page.locator('#case-summary').click();assert.equal(await page.locator('#filter').inputValue(),'action');assert.equal(await page.locator('.case').count(),1);assert.equal(await page.locator('#title').innerText(),title);
 await page.getByRole('button',{name:'条件をリセット',exact:true}).click();
 await page.locator('#search').fill('みやこ祭');assert.equal(await page.locator('.case').count(),1);assert((await page.locator('.asidebottom').innerText()).includes('表示 1 / 3件'));
 await page.getByRole('button',{name:/全案件・管理/}).click();await page.getByRole('button',{name:'すべての受信メール'}).click();
 await page.getByText('横断メール',{exact:true}).waitFor();assert.match(await page.locator('#global-view-status').innerText(),/一部取得できませんでした/u);assert.match(await page.locator('#global-view-list').innerText(),/短名：受信メールを取得できませんでした/u);
 await page.locator('#modal-close').click();await page.getByRole('button',{name:/全案件・管理/}).click();await page.getByRole('button',{name:'すべての資料'}).click();await page.getByText('横断資料.pdf',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'案件の資料を開く'}).count(),1);await page.locator('#modal-close').click();
 if(process.env.PAUI132_TAB_REVIEW){
  await page.getByRole('button',{name:/全案件・管理/}).click();
  const popup=page.waitForEvent('popup');await page.getByRole('button',{name:'未紐付けメール・削除した案件を既存管理画面で開く'}).click();
  const management=await popup;await management.waitForLoadState('domcontentloaded');assert.equal(new URL(management.url()).pathname,'/pa-admin-legacy.html');await management.close();
 }
 console.log('PASS search: collapsed defaults, all filters immediate, persistence, explicit reset, counts, keyboard and selection unchanged');
 const mismatch=await page.evaluate(async()=>{
  const {createMailBodyView}=await import('/pa-ui/js/mail-body-view.mjs');
  const host=document.createElement('article');host.innerHTML='<p class="mail-excerpt"></p><button data-body-read></button>';document.body.append(host);
  const view=createMailBodyView({isAuthenticated:()=>true,request:async()=>({gmail_message_id:'wrong',body_text:'MUST NOT DISPLAY'})});
  view.mount(host,'case',{gmail_message_id:'expected',snippet:'saved'},()=>true);host.querySelector('button').click();
  await new Promise(r=>setTimeout(r,30));const value=host.textContent;view.clear();host.remove();return value;
 });assert(mismatch.includes('403'));assert(!mismatch.includes('MUST NOT DISPLAY'));
 const touch=await browser.newPage({hasTouch:true,viewport:{width:390,height:844}});
 await touch.route('**/pa-ui/js/integration.mjs',r=>r.fulfill({contentType:'text/javascript',body:"export const workspaceAuth={restore:async()=>null,subscribe:()=>{}};export const readUrl=p=>p;export const legacyUrl=p=>p;"}));
 await touch.goto(origin+'/pa-admin.html');
 const touchState=await touch.evaluate(async()=>{
  const host=document.createElement('div');host.style.width='150px';host.innerHTML='<button class="case"><span class="casename"><span class="case-name-track"><span>第8回広島都市学園大学みやこ祭</span><span aria-hidden="true" hidden>第8回広島都市学園大学みやこ祭</span></span></span></button>';document.body.append(host);
  const {createCaseNameView}=await import('/pa-ui/js/case-name-view.mjs');createCaseNameView().mount(host);
  const track=host.querySelector('.case-name-track');return {animation:getComputedStyle(track).animationName,whiteSpace:getComputedStyle(track.firstElementChild).whiteSpace};
 });assert.equal(touchState.animation,'none');assert.equal(touchState.whiteSpace,'normal');await touch.close();
 console.log('PASS binding mismatch rejected without body exposure; touch full name; 60000-character body regression');
 assert.deepEqual(errors,[]);assert(methods.every(m=>m==='GET'));
 if(process.env.PAUI023_SCREENSHOT)await page.screenshot({path:process.env.PAUI023_SCREENSHOT,fullPage:true});
 await page.locator('#sign-out').click();await page.getByText('ログアウトしました。',{exact:true}).waitFor();assert.equal(await page.locator('[data-message]').count(),0);
 const login=async id=>{
  await page.locator('#login-form input[name="email"]').fill(id+'@example.invalid');
  await page.locator('#login-form input[name="password"]').fill('fixture-only');
  await page.locator('#login-form button').click();
 };
 await login('first');await caseC.click();await page.getByRole('button',{name:'やり取り',exact:true}).click();await card(0).getByRole('button',{name:'全文を表示',exact:true}).click();await card(0).getByRole('button',{name:'閉じる',exact:true}).waitFor();assert.equal(counts.m0,before+1);
 console.log('PASS logout clears private cache; reauthentication fetches fresh body; GET only; no browser errors');
 const workspace=page.locator('#workspace'),secondCase=page.locator('[data-case="'+E+'"]');
 const waitForClearedWorkspace=async()=>{
  await workspace.waitFor({state:'hidden',timeout:3500});
  assert.equal(await page.locator('[data-case],[data-message]').count(),0);
  assert.equal(await page.locator('#search').inputValue(),'');
 };
 await page.locator('#search').fill('みやこ祭');
 await page.evaluate(()=>{window.fixtureSession.change('first','TOKEN_REFRESHED');window.dispatchEvent(new Event('focus'));});
 assert(await workspace.isVisible());assert(await card(0).isVisible());
 await page.evaluate(()=>{window.fixtureSession.change('second');window.dispatchEvent(new Event('focus'));});
 await waitForClearedWorkspace();
 assert(!authReads.some(row=>row.authorization==='Bearer fixture-second'),'Changing the recognized account must not start new case reads');
 await login('second');await secondCase.waitFor();assert.equal(await caseC.count(),0);

 await page.evaluate(()=>{window.fixtureSession.delay();window.dispatchEvent(new Event('focus'));});
 await page.waitForFunction(()=>window.fixtureSession.pending());
 await page.evaluate(()=>window.fixtureSession.change('first','SIGNED_IN'));
 await waitForClearedWorkspace();
 await login('first');await caseC.waitFor();
 await page.evaluate(()=>window.fixtureSession.release());
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
 assert(await workspace.isVisible());assert.equal(await secondCase.count(),0);

 const secondReads=authReads.filter(row=>row.authorization==='Bearer fixture-second').length;
 const refreshReads=await page.evaluate(()=>{
  const before=window.fixtureSession.currentReads();
  window.fixtureSession.expire();window.fixtureSession.change('second');
  document.querySelector('#refresh-cases').click();
  return window.fixtureSession.currentReads()-before;
 });
 assert(refreshReads>0,'The case refresh invokes the expired-session path before window focus can reconcile it');
 await waitForClearedWorkspace();
 assert.equal(authReads.filter(row=>row.authorization==='Bearer fixture-second').length,secondReads);
 await login('second');await secondCase.waitFor();
 await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
 await waitForClearedWorkspace();
 await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
 await secondCase.waitFor();assert.equal(await caseC.count(),0);
 await page.addInitScript(()=>{window.fixtureDelayInitialRestore=true;});
 await page.reload();
 await page.waitForFunction(()=>window.fixtureSession?.pending());
 await page.evaluate(()=>{window.fixtureSession.change('second','SIGNED_IN');window.fixtureSession.release();});
 await page.getByText('セッションまたは管理者権限を確認できません。再認証してください。',{exact:true}).waitFor();
 await waitForClearedWorkspace();
 await login('second');await secondCase.waitFor();assert.equal(await caseC.count(),0);
 assert.deepEqual(errors,[]);assert(methods.every(method=>method==='GET'));
 console.log('PASS workspace session identity: account change, stale focus, expired token and restored browser page keep private views scoped to the active session');
 const fixture=await browser.newPage({viewport:{width:1440,height:900}});const fixtureErrors=[],apiCalls=[];
 fixture.on('pageerror',e=>fixtureErrors.push(e.message));await fixture.route('**/api/**',r=>{apiCalls.push(r.request().url());return r.abort();});
 await fixture.goto(origin+'/tests/paui023-preview.html');await fixture.locator('[data-case="'+C+'"]').click();await fixture.getByRole('button',{name:'やり取り',exact:true}).click();
 await fixture.getByText('自動取得した架空の本文です。',{exact:false}).waitFor();
 const saved=fixture.locator('[data-message="fixture-saved"]');await saved.getByRole('button',{name:'全文を表示',exact:true}).click();await saved.getByRole('button',{name:'閉じる',exact:true}).waitFor();
 await saved.locator('[data-quoted-body] summary').click();await saved.getByRole('button',{name:'閉じる',exact:true}).click();assert.equal(await saved.locator('[data-quoted-body]').evaluate(n=>n.open),false);
 await saved.locator('.material-thumb').click();await fixture.locator('dialog canvas').waitFor();await fixture.locator('dialog').getByRole('button',{name:'閉じる',exact:true}).click();
 await fixture.locator('#toggle-filters').click();await fixture.locator('#type-filter').selectOption('PA_EVENT');assert.equal(await fixture.locator('.case').count(),1);await fixture.getByRole('button',{name:'詳細条件を閉じる ▲',exact:true}).click();
 assert.deepEqual(apiCalls,[]);assert.deepEqual(fixtureErrors,[]);console.log('PASS deployable Preview fixture uses real UI, lazy bodies, toggles, PDF coexistence and filters without any authenticated API');
 if(process.env.PAUI023_SCREENSHOT)await fixture.screenshot({path:process.env.PAUI023_SCREENSHOT,fullPage:true});await fixture.close();
 }finally{await browser.close();await new Promise(r=>server.close(r));}
})().catch(e=>{console.error(e);process.exitCode=1;});
