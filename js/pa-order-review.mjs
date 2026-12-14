import {renderPdfPages} from './pa-material-preview.js';

export function showOrderPdf(root, blob, title, signal) {
  const pages=document.createElement('div');
  pages.className='pa-order-pages';
  pages.textContent='PDFを読み込んでいます…';
  root.replaceChildren(pages);
  const render=()=>renderPdfPages(pages,blob,{signal,label:title}).catch(()=>{
    if(!signal?.aborted)pages.textContent='PDFを表示できません。';
  });
  void render();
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

export function mountOrderReview(root, {model, receipt, signal, kind='email'}) {
  const frame=root.querySelector('[data-order-customer]');
  const email=root.querySelector('[data-order-email]');
  const pages=root.querySelector('[data-order-receipt]');
  const buttons=[...root.querySelectorAll('[data-order-view]')];
  const change=view=>{
    for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.orderView===view));
    root.querySelector('[data-order-email-panel]').hidden=view!=='email';
    frame.hidden=view!=='customer';
    pages.hidden=view!=='receipt';
    if(view==='receipt'&&!pages.hasChildNodes())showOrderPdf(pages,receipt,'正式受注確認書（確認用）',signal);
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
  root.querySelector('[data-open-order-customer]').onclick=()=>change('customer');
  change(kind);
}
