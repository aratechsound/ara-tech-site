import {renderPdfPages} from './pa-material-preview.js';

export function showOrderPdf(root, blob, title, signal, {confirmation=false,thumbnail=false,maxHeight}={}) {
  const pages=document.createElement('div');
  pages.className='pa-order-pages';
  pages.textContent='PDFを読み込んでいます…';
  root.replaceChildren(pages);
  const narrow=window.matchMedia('(max-width: 760px)').matches;
  const originalHeight=Math.min(540,Math.max(150,Math.round(window.innerHeight*(narrow?0.33:0.50))));
  const render=async()=>{
    try{
      pages.textContent='PDFを読み込んでいます…';
      await renderPdfPages(pages,blob,{
        signal,label:title,
        maxWidth:confirmation?720:thumbnail?216:undefined,
        maxHeight:maxHeight??(confirmation?undefined:originalHeight),
        maxPages:thumbnail?1:undefined,
        requiredContentPages:confirmation?2:0
      });
    }catch{
      if(signal?.aborted)return;
      const retry=document.createElement('button');
      retry.type='button';
      retry.className='action quiet';
      retry.textContent='PDFの表示を再試行';
      retry.addEventListener('click',()=>void render(),{once:true});
      pages.replaceChildren('PDFを表示できません。',retry);
    }
  };
  void render();
  if(confirmation)return;
  const zoom=document.createElement('button');
  zoom.type='button';
  zoom.className='action quiet';
  zoom.textContent='原本を拡大';
  zoom.onclick=()=>{
    const dialog=document.createElement('dialog'), close=document.createElement('button');
    const large=document.createElement('div');
    const controller=new AbortController();
    dialog.className='pa-order-zoom';
    dialog.setAttribute('aria-label',title);
    close.type='button';
    close.textContent='閉じる';
    large.className='pa-order-pages';
    dialog.append(close,large);
    document.body.append(dialog);
    const abort=()=>dialog.close();
    signal?.addEventListener('abort',abort,{once:true});
    dialog.addEventListener('close',()=>{
      controller.abort();
      signal?.removeEventListener('abort',abort);
      dialog.remove();
      if(zoom.isConnected)zoom.focus({preventScroll:true});
    },{once:true});
    close.onclick=abort;
    dialog.showModal();
    void renderPdfPages(large,blob,{signal:controller.signal,label:title}).catch(()=>{
      if(!controller.signal.aborted)large.textContent='PDFを表示できません。';
    });
  };
  root.prepend(zoom);
}

export function openArchivedPdf(blob, version, copy) {
  const dialog=document.createElement('dialog');
  dialog.className='pa-order-document';
  const heading=document.createElement('h2'), detail=document.createElement('p');
  const pages=document.createElement('div'), save=document.createElement('a'), close=document.createElement('button');
  const controller=new AbortController();
  const trigger=document.activeElement, url=URL.createObjectURL(blob);
  const accepted=copy==='accepted';
  const title=(accepted?'成立控え':'発行時条件から再生成した確認書')+' 第'+version+'版';
  heading.textContent=title;
  dialog.setAttribute('aria-label',title);
  detail.textContent=accepted?'保存済みの成立控えです。':'保存された発行時の条件と見積原本から再生成しました。メールに添付された書類は送信メールで確認できます。';
  save.className='action quiet';save.href=url;save.download=title+'.pdf';save.textContent='PDFを保存';
  close.type='button';close.textContent='閉じる';close.className='action quiet';close.onclick=()=>dialog.close();
  dialog.className='pa-order-full-review';
  const header=document.createElement('header'),footer=document.createElement('footer');
  header.append(heading,close);pages.dataset.reviewScroll='';pages.dataset.orderReceipt='';
  const zoom=document.createElement('select');zoom.setAttribute('aria-label','表示倍率');
  for(const [label,value] of [['全体','fit'],['原寸','1'],['125%','1.25'],['150%','1.5']])zoom.add(new Option(label,value));
  const prev=document.createElement('button'),next=document.createElement('button'),counter=document.createElement('output');
  prev.textContent='前頁';next.textContent='次頁';
  let current=0;
  function show(delta){
    const all=[...pages.querySelectorAll('canvas')];
    if(!all.length)return;
    current=Math.max(0,Math.min(all.length-1,current+delta));
    for(const canvas of all){
      canvas.dataset.fitWidth ||= canvas.style.width;
      canvas.style.width=zoom.value==='fit'?canvas.dataset.fitWidth:(794*Number(zoom.value))+'px';
      canvas.style.maxWidth=zoom.value==='fit'?'100%':'none';canvas.style.height='auto';
    }
    pages.scrollTop+=all[current].getBoundingClientRect().top-pages.getBoundingClientRect().top;
    counter.value=(current+1)+' / '+all.length;
    prev.disabled=current===0;next.disabled=current===all.length-1;
  }
  const observer=new MutationObserver(()=>show(0));
  observer.observe(pages,{childList:true,subtree:true});
  dialog.addEventListener('close',()=>observer.disconnect(),{once:true});
  prev.onclick=()=>show(-1);next.onclick=()=>show(1);zoom.onchange=()=>show(0);
  footer.append(detail,prev,counter,next,zoom,save);
  dialog.append(header,pages,footer);
  document.body.append(dialog);
  dialog.addEventListener('close',()=>{controller.abort();URL.revokeObjectURL(url);dialog.remove();if(trigger?.isConnected)trigger.focus();},{once:true});
  dialog.showModal();
  showOrderPdf(pages,blob,title,controller.signal,{confirmation:true,maxHeight:Math.max(150,pages.clientHeight-32)});
}

export function openOrderDocument(trigger,{model,receipt,signal}) {
  const dialog=document.createElement('dialog');
  dialog.className='pa-order-document';
  dialog.setAttribute('aria-labelledby','pa-order-document-title');
  dialog.innerHTML=`<div class="pa-order-document-bar">
    <h2 id="pa-order-document-title">正式受注確認書（確認用）</h2>
    <button type="button" class="action quiet" data-close-document>閉じる</button></div>
    <div class="inlinebtns">
      <button type="button" class="action quiet" data-order-view="receipt">確認書PDF</button>
      <button type="button" class="action quiet" data-order-view="customer">顧客の確認画面</button>
      <a class="action quiet" data-order-save download="正式受注確認書_確認用.pdf">確認書PDFを保存</a>
    </div>
    <iframe data-order-customer title="顧客の確認画面" hidden></iframe>
    <div data-order-receipt></div>`;
  const controller=new AbortController();
  const url=URL.createObjectURL(receipt);
  const title=model.customer_snapshot.terms.confirmation_title||'正式受注確認書';
  dialog.querySelector('h2').textContent=title+'（確認用）';
  const save=dialog.querySelector('[data-order-save]');
  save.download=title+'_確認用.pdf';save.href=url;
  const close=()=>dialog.close();
  dialog.querySelector('[data-close-document]').onclick=close;
  signal?.addEventListener('abort',close,{once:true});
  dialog.addEventListener('close',()=>{
    controller.abort();
    URL.revokeObjectURL(url);
    signal?.removeEventListener('abort',close);
    dialog.remove();
    if(trigger.isConnected&&!signal?.aborted)trigger.focus({preventScroll:true});
  },{once:true});
  document.body.append(dialog);
  dialog.showModal();
  mountOrderReview(dialog,{model,receipt,signal:controller.signal,kind:'receipt'});
}

export function mountOrderReview(root, {model, receipt, signal, kind='email', maxHeight, onView}) {
  const frame=root.querySelector('[data-order-customer]');
  const email=root.querySelector('[data-order-email]');
  const pages=root.querySelector('[data-order-receipt]');
  const buttons=[...root.querySelectorAll('[data-order-view]')];
  const change=view=>{
    for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.orderView===view));
    const emailPanel=root.querySelector('[data-order-email-panel]');
    if(emailPanel)emailPanel.hidden=view!=='email';
    frame.hidden=view!=='customer';
    pages.hidden=view!=='receipt';
    if(view==='receipt'&&!pages.hasChildNodes())
      showOrderPdf(pages,receipt,(model.customer_snapshot.terms.confirmation_title||'正式受注確認書')+'（確認用）',signal,{confirmation:true,maxHeight});
    onView?.(view);
  };
  const ready=event=>{
    if(event.origin===location.origin&&event.source===frame.contentWindow&&event.data?.type==='pa-contract-preview-ready')
      frame.contentWindow.postMessage({type:'pa-contract-preview-model',snapshot:model.customer_snapshot},location.origin);
  };
  window.addEventListener('message',ready,{signal});
  frame.src='/pa-contract.html?mode=admin-pre-issue';
  if(model.html){
    email.addEventListener('load',()=>{
      email.contentDocument?.querySelector('a[href="#formal-order-customer-preview"]')?.addEventListener('click',event=>{
        event.preventDefault();
        change('customer');
      },{signal});
    },{signal});
    email.srcdoc=model.html;
  }
  for(const button of buttons)button.onclick=()=>change(button.dataset.orderView);
  const openCustomer=root.querySelector('[data-open-order-customer]');
  if(openCustomer)openCustomer.onclick=()=>change('customer');
  change(kind);
}
