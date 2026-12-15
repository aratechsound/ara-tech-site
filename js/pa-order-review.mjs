import {renderPdfPages} from './pa-material-preview.js';

export function showOrderPdf(root, blob, title, signal, {confirmation=false}={}) {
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
        maxWidth:confirmation?720:undefined,
        maxHeight:confirmation?undefined:originalHeight,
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

export function mountOrderReview(root, {model, receipt, signal, kind='email'}) {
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
      showOrderPdf(pages,receipt,(model.customer_snapshot.terms.confirmation_title||'正式受注確認書')+'（確認用）',signal,{confirmation:true});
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
