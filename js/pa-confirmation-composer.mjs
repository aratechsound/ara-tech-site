import {encodeAttachments,validateAttachmentSizes} from '../pa-ui/js/reply-state.mjs';
import {remainingDraftAttachments} from '../pa-ui/js/mail-drafts.mjs';
import {sentReceipt} from '../pa-ui/js/send-completion.mjs';
import {mountOrderReview,showOrderPdf} from './pa-order-review.mjs';

// Session-only drafts: attachment bytes are never silently reconstructed after reload.
const drafts = new Map();
const text = (node, value) => { node.textContent = String(value ?? ''); };

// Both estimate-only and formal-order messages use this editor. The caller
// supplies the purpose-specific, server-validated preview and send operations.
export function openCommercialComposer({context, estimate, registerEstimate, preview, send, purpose='confirmation', order}) {
  if (!['confirmation','estimate','invoice'].includes(purpose)) throw Error('invalid_composer_purpose');
  const formal=purpose==='confirmation';
  const invoice=purpose==='invoice',documentLabel=invoice?'請求書':'見積';
  const caseId=context.case.id;
  if (context.signal?.aborted || context.getCurrentCase()?.id !== caseId) return null;
  const draft=order?.previewOnly?null:formal?context.confirmationDraft:invoice?context.invoiceDraft:context.estimateDraft;
  const draftKey=`${purpose}:${caseId}`;
  const defaultsFor=type=>{
    const rental=type==='EQUIPMENT_RENTAL';
    const title=rental?'機材レンタル契約確認':'正式受注確認';
    return {subject:('【ARA-TECH】'+title+'｜'+(context.case.event_name||'')).slice(0,240),
      body:'お世話になっております。\n見積書と'+(rental?'機材レンタル契約':'正式受注')+'の内容をご確認ください。'};
  };
  let activeProfile=order?.profileFields?.().contract_type||'';
  const saved=draft?.read() || (!order?.previewOnly&&drafts.get(draftKey)) || {recipient:order?.previewOnly?'preview@example.invalid':context.case.email || '',subject:`【ARA-TECH】${formal?'正式受注確認':invoice?'請求書':'お見積り'}｜${context.case.event_name || ''}`.slice(0,240),body:formal?'お世話になっております。\n見積書と正式受注の内容をご確認ください。':`お世話になっております。\n${invoice?'請求書':'見積書'}をご確認ください。`,attachments:[]};
  const dialog=document.createElement(order?'section':'dialog');
  dialog.className=order?'pa-order-editor':'pa-commercial-dialog';
  const heading=order?.registerOnly?'見積原本を登録':formal?'正式受注メールを作成':invoice?'請求書メールを作成':'見積メールを作成';
  dialog.setAttribute('aria-label',heading);
  dialog.innerHTML=`<form method="dialog"><h2>${heading}</h2>
    ${order?.previewOnly?'<p class="hint">監査用プレビュー。送信・保存は無効です。</p>':''}
    <div data-editor>
    <p data-estimate></p><fieldset data-original hidden><legend>対象見積を登録</legend>
    <label class="field">見積PDF原本<input name="quoteFile" type="file" accept="application/pdf,.pdf"></label>
    <label class="field" ${order?'data-quote-amount-label hidden':''}>税込見積金額（円）<input name="quoteAmount" type="number" min="1" step="1"></label>
    <iframe title="選択した見積原本" referrerpolicy="no-referrer" hidden></iframe>
    <label ${order?'hidden':''}><input name="quoteMatched" type="checkbox">PDF原本と税込金額が一致することを確認しました</label>
    ${order?'<p data-amount-status role="status"></p><div data-selected-original></div>':''}
    <button type="button" data-register disabled>見積原本を登録</button></fieldset>
    <div ${order?.registerOnly?'hidden':''}>${order?'<button type="button" data-replace-document hidden>最新の見積・条件で確認書を作り直す</button>':''}
    <label class="field">To<input name="recipient" type="email" required autocomplete="off"></label>
    <label class="field">件名<input name="subject" maxlength="240" required></label>
    <label class="field">本文<textarea name="body" maxlength="19000" rows="8"></textarea></label>
    <label class="field">参考資料を追加<input name="files" type="file" multiple></label>
    <p class="hint">${documentLabel}原本を含め、添付は合計3 MiBまでです。${formal?'確認ページのリンクは自動で付けます。':''}</p><ul data-files></ul><ul data-missing></ul><p class="hint" data-draft-status hidden></p>
    <button type="button" data-preview>送信内容を確認</button></div></div>
    <section data-review hidden><h3>送信前の確認</h3><p data-recipient></p><p data-subject></p><p data-quote></p>
    ${formal?'<p>確認リンクは発行時に自動で入ります。</p>':''}<pre data-body></pre><ul data-review-files></ul>
    <details ${formal?'':'hidden'}><summary>キャンセル・支払条件を確認</summary><pre data-terms></pre></details>
    <button type="button" data-edit>編集に戻る</button>
    ${order?'<div data-order-review></div>':''}
    <label ${order?'hidden':''}><input type="checkbox" name="confirmed">宛先・件名・本文・添付・${documentLabel}を確認しました</label>
    <button type="submit" data-send disabled>確認した内容で送信する</button></section>
    <p data-status role="status" aria-live="polite"></p><button type="button" data-close>閉じる</button></form>`;
  (order?.host||document.body).append(dialog);
  const form=dialog.querySelector('form'), field=form.elements, editor=dialog.querySelector('[data-editor]'),review=dialog.querySelector('[data-review]');
  const status=dialog.querySelector('[data-status]'),sendButton=dialog.querySelector('[data-send]');
  const previewButton=dialog.querySelector('[data-preview]');
  let fullReview;
  const closeReview=()=>{if(fullReview?.open)fullReview.close();fullReview?.remove();fullReview=null;};
  const showFullReview=(model,receipt,documentOnly)=>{
    closeReview();
    const modal=document.createElement('dialog');
    fullReview=modal;
    modal.className='pa-order-full-review';
    modal.setAttribute('aria-label',documentOnly?'正式受注確認書':'送信前の確認');
    modal.innerHTML=`<header><div class="inlinebtns" aria-label="確認する内容">
      ${documentOnly?'':'<button type="button" data-order-view="email">完成メール</button>'}
      <button type="button" data-order-view="customer">顧客の確認画面</button>
      <button type="button" data-order-view="receipt">確認書PDF</button></div><button type="button" data-review-close>閉じる</button></header>
      <div data-review-scroll tabindex="0"><div data-fit-box><div data-order-content>
        <div class="facts" data-review-facts></div>
        <div data-order-email-panel><iframe data-order-email title="完成メール" sandbox="allow-same-origin"></iframe>
        <button type="button" data-open-order-customer>顧客の確認画面を見る</button></div>
        <iframe data-order-customer title="顧客の確認画面"></iframe><div data-order-receipt></div>
      </div></div></div>
      <footer><button type="button" data-review-edit>編集に戻る</button>
        <div class="inlinebtns"><label>表示倍率 <select data-review-scale>
          <option value="fit">全体</option><option value="1">原寸</option><option value="1.25">125%</option><option value="1.5">150%</option>
        </select></label><button type="button" data-review-prev>前頁</button><output data-review-page></output><button type="button" data-review-next>次頁</button></div>
        <button type="button" class="action blue" data-review-send>確認した内容で送信する</button>
        <p data-review-status role="status"></p></footer>`;
    document.body.append(modal);
    const scroll=modal.querySelector('[data-review-scroll]'), content=modal.querySelector('[data-order-content]');
    const facts=modal.querySelector('[data-review-facts]');
    if(!documentOnly){
      const headings=[['宛先',model.recipient],['件名',model.subject],['添付',(model.attachments||[]).map(file=>file.filename).join(' ／ ')]];
      for(const [label,value] of headings){const row=document.createElement('p');row.textContent=label+'　'+(value||'なし');facts.append(row);}
    }
    const pdf=modal.querySelector('[data-order-receipt]'), scale=modal.querySelector('[data-review-scale]');
    const prev=modal.querySelector('[data-review-prev]'), next=modal.querySelector('[data-review-next]'), pageLabel=modal.querySelector('[data-review-page]');
    const submit=modal.querySelector('[data-review-send]'), back=modal.querySelector('[data-review-edit]'), close=modal.querySelector('[data-review-close]');
    let kind=documentOnly?'receipt':'email',page=0;
    const pages=()=>[...pdf.querySelectorAll('canvas')];
    const go=delta=>{
      const available=pages();page=Math.max(0,Math.min(available.length-1,page+delta));
      if(available[page])scroll.scrollTop+=available[page].getBoundingClientRect().top-scroll.getBoundingClientRect().top;
      pageLabel.value=available.length?`${page+1} / ${available.length}`:'';
      prev.disabled=page===0;next.disabled=page>=available.length-1;
    };
    const fit=()=>{
      const width=Math.min(800,Math.max(1,scroll.clientWidth-16));
      content.style.transform='';scroll.firstElementChild.style.height='';scroll.firstElementChild.style.width='';
      content.style.width=kind==='email'?'794px':scale.value==='fit'?width+'px':Math.round(794*Number(scale.value))+'px';
      for(const canvas of pages()){
        if(!canvas.dataset.fitWidth)canvas.dataset.fitWidth=canvas.style.width;
        canvas.style.width=scale.value==='fit'?canvas.dataset.fitWidth:Math.round(794*Number(scale.value))+'px';
        canvas.style.height='auto';
      }
      const frame=kind==='customer'?modal.querySelector('[data-order-customer]'):modal.querySelector('[data-order-email]');
      if(kind!=='receipt'){
        try{
          const body=frame.contentDocument?.body;
          if(body){
            frame.style.minHeight='0';
            frame.style.height='1px';
            frame.style.height=Math.max(1,body.scrollHeight+24)+'px';
            if(kind==='email'){
              const factor=scale.value==='fit'
                ?String(Math.min(1,width/794,Math.max(1,scroll.clientHeight-24)/content.scrollHeight))
                :scale.value;
              content.style.transform='scale('+factor+')';
              const box=scroll.firstElementChild;
              box.style.width=Math.ceil(794*factor)+'px';
              box.style.height=Math.ceil(content.scrollHeight*factor)+'px';
            }
          }
        }catch{}
      }
      prev.hidden=next.hidden=pageLabel.hidden=kind!=='receipt';
    };
    const observers=new MutationObserver(()=>{if(kind==='receipt'){fit();go(0);}});
    observers.observe(pdf,{childList:true,subtree:true});
    scale.onchange=()=>{fit();if(kind==='receipt')go(0);};
    prev.onclick=()=>go(-1);next.onclick=()=>go(1);
    for(const frame of modal.querySelectorAll('iframe'))frame.addEventListener('load',fit);
    const returnToEdit=()=>{if(sending)return;invalidate();field.body.focus();};
    close.onclick=back.onclick=returnToEdit;
    modal.addEventListener('cancel',event=>{event.preventDefault();returnToEdit();});
    const viewportObserver=new ResizeObserver(fit);
    viewportObserver.observe(scroll);
    modal.addEventListener('close',()=>{observers.disconnect();viewportObserver.disconnect();},{once:true});
    submit.hidden=documentOnly||order.previewOnly;
    submit.onclick=()=>form.requestSubmit();
    modal.showModal();
    mountOrderReview(modal,{model,receipt,signal:reviewController.signal,kind,
      maxHeight:Math.max(160,scroll.clientHeight-22),onView:view=>{kind=view;page=0;facts.hidden=view!=='email';scroll.scrollTop=0;fit();}});
  };
  let files=[...saved.attachments], missing=[...(saved.missingAttachments||[])], persisted=saved.persisted, revision=0, snapshot=null, busy=false, sending=false, locked=false, operationId=null;
  let currentEstimate=estimate || null, quoteUrl=null, registeredHere=false, refreshOnClose=false, pendingRefresh=null;
  let documentFingerprint=draft?.reviewedDocument?.()||saved.documentFingerprint||'', quoteGeneration=0, extraction=null, reviewController;
  let confirmedAmountFingerprint='';
  const paDefaults=defaultsFor('PA_EVENT'), rentalDefaults=defaultsFor('EQUIPMENT_RENTAL');
  const suggested=defaultsFor(activeProfile);
  field.recipient.value=saved.recipient;
  field.subject.value=order&&[paDefaults.subject,rentalDefaults.subject].includes(saved.subject)?suggested.subject:saved.subject;
  field.body.value=order&&[paDefaults.body,rentalDefaults.body].includes(saved.body)?suggested.body:saved.body;
  if(order?.previewOnly){
    for(const fieldToRead of [field.recipient,field.subject,field.body])fieldToRead.readOnly=true;
    field.files.disabled=true;
  }
  const original=dialog.querySelector('[data-original]'),quoteFrame=original.querySelector('iframe'),registerButton=dialog.querySelector('[data-register]');
  const renderEstimate=()=>{original.hidden=Boolean(currentEstimate);text(dialog.querySelector('[data-estimate]'),currentEstimate?`対象${documentLabel}：第${currentEstimate.revision_number}版 ${currentEstimate.original_filename || ''}`:`対象${documentLabel}が未登録です。原本を登録してください。`);};
  renderEstimate();
  const message=value=>{text(status,value);const live=fullReview?.querySelector('[data-review-status]');if(live)text(live,value);};
  const store=()=>{
    if(order?.registerOnly||order?.previewOnly)return;
    const value={recipient:field.recipient.value,subject:field.subject.value,body:field.body.value,attachments:files,missingAttachments:missing,documentFingerprint};
    if(draft)persisted=draft.save(value);else drafts.set(draftKey,value);
    const hint=dialog.querySelector('[data-draft-status]');
    text(hint,missing.length?'添付情報だけが復元されました。ファイルを再選択するか、一覧から外してください。':persisted===false?'下書きを保存できません。タブを閉じると内容が失われます。':'');hint.hidden=!hint.textContent;
  };
  const invalidate=()=>{revision++;snapshot=null;closeReview();reviewController?.abort();dialog.querySelector('[data-order-review]')?.replaceChildren();field.confirmed.checked=false;sendButton.disabled=true;review.hidden=true;editor.hidden=false;message('');store();};
  dialog.addEventListener('order-profile-change',()=>{
    const old=defaultsFor(activeProfile);
    activeProfile=order?.profileFields?.().contract_type||'';
    const next=defaultsFor(activeProfile);
    if(field.subject.value===old.subject)field.subject.value=next.subject;
    if(field.body.value===old.body)field.body.value=next.body;
    documentFingerprint='';confirmedAmountFingerprint='';draft?.rememberDocument?.('');invalidate();
  });
  const renderFiles=()=>{
    const list=dialog.querySelector('[data-files]');list.replaceChildren();
    files.forEach((file,index)=>{const li=document.createElement('li'),remove=document.createElement('button');
      text(li,`${file.filename}（${Math.ceil(file.size/1024)} KB） `);remove.type='button';text(remove,'削除');
      remove.setAttribute('aria-label',`${file.filename}を削除`);remove.onclick=()=>{files.splice(index,1);invalidate();renderFiles();};li.append(remove);list.append(li);});
    const missingList=dialog.querySelector('[data-missing]');missingList.replaceChildren();
    missing.forEach((file,index)=>{const li=document.createElement('li'),remove=document.createElement('button');
      text(li,`${file.filename}（再読込後は再選択が必要） `);remove.type='button';text(remove,'外す');remove.setAttribute('aria-label',`${file.filename}の添付情報を外す`);
      remove.onclick=()=>{missing.splice(index,1);invalidate();renderFiles();};const retry=document.createElement('button');
      retry.type='button';retry.textContent='再指定';retry.onclick=()=>field.files.click();
      li.append(retry,remove);missingList.append(li);});
    previewButton.disabled=busy;
  };
  for(const control of [field.recipient,field.subject,field.body])control.addEventListener('input',invalidate);
  const updateQuoteGate=()=>{field.quoteMatched.checked=false;registerButton.disabled=order ? !extraction||!field.quoteAmount.checkValidity()||!field.quoteAmount.value : true;};
  const loadQuote=async(file)=>{
    const generation=++quoteGeneration;
    extraction=null;
    updateQuoteGate();if(quoteUrl)URL.revokeObjectURL(quoteUrl);quoteUrl=null;
    quoteFrame.hidden=!file;
    if(order){
      quoteFrame.hidden=true;
      field.quoteAmount.value='';
      const amountStatus=original.querySelector('[data-amount-status]');
      const amountLabel=original.querySelector('[data-quote-amount-label]');
      const originalHost=original.querySelector('[data-selected-original]');
      originalHost.replaceChildren();
      amountLabel.hidden=true;
      if(!file)return;
      showOrderPdf(originalHost,file,'選択した見積原本',context.signal);
      text(amountStatus,'税込金額を読み取っています…');
      try {
        const result=await order.extract(file);
        if(generation!==quoteGeneration||context.signal?.aborted)return;
        extraction=result;
        const certain=result.status==='HIGH_CONFIDENCE'&&Number.isSafeInteger(result.amount_minor);
        field.quoteAmount.value=certain?String(result.amount_minor):'';
        field.quoteAmount.readOnly=certain;
        amountLabel.hidden=certain;
        text(amountStatus,certain?'':'金額を一つに特定できません。原本を確認して税込金額を入力してください。');
        updateQuoteGate();
      }catch(error){if(generation===quoteGeneration)text(amountStatus,`PDFを確認できません：${error.message}`);}
      return;
    }
    if(file){quoteUrl=URL.createObjectURL(new Blob([file],{type:'application/pdf'}));quoteFrame.src=quoteUrl;}
  };
  let selectedQuote=null;
  field.quoteFile.addEventListener('change',()=>{selectedQuote=field.quoteFile.files?.[0]||null;void loadQuote(selectedQuote);});
  if(order?.materials?.length){
    const label=document.createElement('label'),picker=document.createElement('select');
    label.className='field';
    label.textContent='案件資料からPDFを選ぶ';
    picker.append(new Option('PCのPDFまたは案件資料を選択',''));
    order.materials.forEach((item,index)=>picker.append(new Option(item.original_filename||item.display_title,String(index))));
    label.append(picker);
    original.prepend(label);
    picker.onchange=async()=>{
      selectedQuote=null;field.quoteFile.value='';
      const version=++quoteGeneration;extraction=null;updateQuoteGate();
      if(!picker.value){void loadQuote(null);return;}
      try{
        const item=order.materials[Number(picker.value)];
        const blob=await order.material(item);
        if(version!==quoteGeneration||context.signal?.aborted)return;
        selectedQuote=new File([blob],item.original_filename||item.display_title,{type:'application/pdf'});
        void loadQuote(selectedQuote);
      }catch{if(version===quoteGeneration)message('案件資料の原本を取得できませんでした。');}
    };
    field.quoteFile.addEventListener('change',()=>{picker.value='';});
  }
  field.quoteAmount.addEventListener('input',updateQuoteGate);
  field.quoteMatched.addEventListener('change',()=>{registerButton.disabled=!field.quoteMatched.checked;});
  registerButton.onclick=async()=>{
    if(busy||locked||order?.previewOnly||(order?!extraction:!field.quoteMatched.checked)||!registerEstimate)return;
    const file=selectedQuote,amount=Number(field.quoteAmount.value);
    if(!file||!/\.pdf$/iu.test(file.name)||!file.size||file.size>1500000||!Number.isSafeInteger(amount)||amount<1||amount>9999999999){message('PDF原本と正しい税込金額を指定してください。');return;}
    busy=true;original.disabled=true;message('見積原本を登録しています…');
    try{
      const result=await registerEstimate({file,amount,verifyAmount:Boolean(order)});
      if(context.signal?.aborted||context.getCurrentCase()?.id!==caseId)return;
      currentEstimate={...result,original_filename:file.name};registeredHere=true;renderEstimate();invalidate();message('見積原本を登録しました。メールの編集を続けてください。');
      if(order?.registerOnly){closeInline();return;}
      if(order)void Promise.resolve().then(()=>order.onRegistered?.(currentEstimate,file)).catch(()=>{
        if(!context.signal?.aborted)message('見積原本を登録しました。案件一覧の状態を再取得できませんでした。');
      });
    }catch(error){message(`見積原本を登録できません：${error.message}`);}
    finally{busy=false;original.disabled=false;}
  };
  field.files.addEventListener('change',async()=>{
    const version=++revision,picked=[...field.files.files];field.files.value='';
    try{const added=await encodeAttachments(picked);if(version!==revision||context.signal?.aborted)return;
      validateAttachmentSizes([...files,...added]);files.push(...added);missing=remainingDraftAttachments(missing,added);invalidate();renderFiles();
    }catch{message('添付は空でないファイルを選び、見積原本を含め合計3 MiB以内にしてください。');}
  });
  const showReview=async(documentOnly=false,replaceDocument=false)=>{
    if(busy||locked||!documentOnly&&!form.reportValidity())return;
    if(!documentOnly&&missing.length){
      message('タブの再読込などで添付の実ファイルを保持できていません。再選択が必要な添付をご確認ください。');
      return;
    }
    if(!currentEstimate){message('先にこの画面で見積原本と金額を確認・登録してください。');return;}
    if(order?.profileFields&&!order.profileFields().contract_type){message('先に契約区分を選択してください。');return;}
    const version=++revision;busy=true;previewButton.disabled=true;message(documentOnly?'確認用の書類を準備しています…':'送信内容を確認しています…');
    const payload={recipient:field.recipient.value,subject:field.subject.value,body:field.body.value,attachments:[...files],...order?.profileFields?.()};
    try{
      if(!documentOnly&&new TextEncoder().encode(JSON.stringify(payload)).length>4_350_000)throw Error('request_too_large');
      let result,receipt;
      if(order){
        const contract=await order.document();
        if(version!==revision||context.signal?.aborted)return;
        if(contract.rental_year_required){order.needsRentalYear?.(contract.rental_year_required);message('見積原本のレンタル期間に年を指定してください。');return;}
        documentFingerprint=draft?.reviewedDocument?.()||documentFingerprint;
        const changed=documentFingerprint&&documentFingerprint!==contract.fingerprint;
        if(changed&&!replaceDocument){
          dialog.querySelector('[data-replace-document]').hidden=false;
          throw Error('保存した確認用の版から見積または条件が変更されました。最新情報を確認してから確認書を作り直してください。');
        }
        if(documentOnly)result={...contract,terms:contract.customer_snapshot.terms};
        else {
          payload.document_fingerprint=contract.fingerprint;
          payload.amount_confirmed=confirmedAmountFingerprint===contract.fingerprint;
          const amount=contract.amount_extraction;
          if(!order.previewOnly&&amount?.status==='HIGH_CONFIDENCE'&&amount.amount_minor!==contract.estimate.amount_minor)
            throw Error('原本の税込額と登録済みの金額が一致しません。現在の見積を確認・訂正してください。');
          if(!order.previewOnly&&amount?.status!=='HIGH_CONFIDENCE'&&!payload.amount_confirmed){
            showAmountCheck(contract);
            return;
          }
          result=await preview(payload);
        }
        receipt=await order.receipt(contract.fingerprint);
        if(version!==revision||context.signal?.aborted)return;
        documentFingerprint=contract.fingerprint;
        if(!order.previewOnly)draft?.rememberDocument?.(documentFingerprint);
        dialog.querySelector('[data-replace-document]').hidden=true;
        store();
      }else result=await preview(payload);
      if(version!==revision||context.signal?.aborted||context.getCurrentCase()?.id!==caseId)return;
      snapshot=documentOnly?null:{payload,model:result};operationId=null;editor.hidden=true;review.hidden=false;
      text(dialog.querySelector('[data-recipient]'),`To：${result.recipient}`);text(dialog.querySelector('[data-subject]'),`件名：${result.subject}`);
      text(dialog.querySelector('[data-quote]'),`対象${documentLabel}：第${result.estimate.revision_number}版 ${result.estimate.original_filename}${order?'':`／${Number(result.estimate.amount_minor).toLocaleString('ja-JP')}円（税込）`}`);
      text(dialog.querySelector('[data-body]'),result.body);text(dialog.querySelector('[data-terms]'),formal?`${result.terms.cancellation_terms}\n\n${result.terms.payment_terms}`:'');
      const list=dialog.querySelector('[data-review-files]');list.replaceChildren();(result.attachments||[]).forEach(item=>{const li=document.createElement('li');text(li,`${item.filename}（${Math.ceil(item.size/1024)} KB）`);list.append(li);});
      if(order){
        review.querySelector('h3').textContent=documentOnly?'正式受注確認書（確認用）':'送信前の確認';
        reviewController?.abort();
        reviewController=new AbortController();
        showFullReview(result,receipt,documentOnly);
        sendButton.hidden=documentOnly||order.previewOnly;
        sendButton.disabled=documentOnly||order.previewOnly;
        dialog.querySelector('[data-recipient]').hidden=documentOnly;
        dialog.querySelector('[data-subject]').hidden=documentOnly;
        dialog.querySelector('[data-body]').hidden=true;
      }
      message('');if(!order){review.querySelector('h3').tabIndex=-1;review.querySelector('h3').focus();}
    }catch(error){message(error.message==='case_details_incomplete'?'正式受注確認には、案件名・開催日・会場・依頼概要・担当者の入力が必要です。案件の基本情報を確認してください。':error.message==='request_too_large'?'添付を含むデータが大きすぎます。添付を減らしてください。':error.message==='reply_attachments_too_large'?`${documentLabel}原本を含む添付の合計が3 MiBを超えています。添付を減らしてください。`:`確認できません：${error.message}`);}
    finally{busy=false;previewButton.disabled=false;}
  };
  function showAmountCheck(contract){
    dialog.querySelector('[data-order-amount-check]')?.remove();
    const label=document.createElement('label'),input=document.createElement('input');
    label.dataset.orderAmountCheck='';
    input.type='checkbox';
    label.append(input,document.createTextNode(`原本を確認し、登録済みの税込 ${Number(contract.estimate.amount_minor).toLocaleString('ja-JP')}円を使用する`));
    input.checked=confirmedAmountFingerprint===contract.fingerprint;
    input.onchange=()=>{confirmedAmountFingerprint=input.checked?contract.fingerprint:'';};
    previewButton.before(label);
    message('PDFから税込金額を一つに特定できません。原本を確認してください。');
  }
  previewButton.onclick=()=>showReview();
  if(order)dialog.querySelector('[data-replace-document]').onclick=()=>showReview(true,true);
  dialog.querySelector('[data-edit]').onclick=()=>{invalidate();field.body.focus();};
  field.confirmed.onchange=()=>{sendButton.disabled=!field.confirmed.checked||!snapshot||busy||locked;};
  form.onsubmit=async event=>{
    event.preventDefault();if(!send||order?.previewOnly||!snapshot||(!order&&!field.confirmed.checked)||busy||locked)return;
    busy=true;sending=true;refreshOnClose=true;sendButton.disabled=true;dialog.querySelector('[data-edit]').disabled=true;operationId ||= crypto.randomUUID();
    const final=fullReview?.querySelector('[data-review-send]');
    if(final)final.disabled=true;
    message('送信結果を確認しています…');
    try{
      const result=await send({...snapshot.payload,preview_fingerprint:snapshot.model.fingerprint,operation_id:operationId});
      locked=true;
      const receipt=sentReceipt(caseId,result);
      if(!receipt){
        message('送信結果を確認できません。再送せず、この案件の配送履歴を確認してください。');
        return;
      }
      draft?.clear();drafts.delete(draftKey);refreshOnClose=false;
      if(order)closeInline();else dialog.close('sent');
      if(context.sentCommercial)context.sentCommercial(receipt);
      else if(!context.signal?.aborted&&context.getCurrentCase()?.id===caseId)void context.refreshCommercial();
    }catch(error){locked=true;message(error.message==='stale_confirmation_preview'?'内容が変更されています。画面を閉じ、最新状態を確認してください。':'送信結果を確認できません。再送せず、この案件の配送履歴を確認してください。');}
    finally{busy=false;sending=false;if(!dialog.isConnected&&!context.signal?.aborted&&context.getCurrentCase()?.id===caseId){if(pendingRefresh)await pendingRefresh;if(!context.signal?.aborted&&context.getCurrentCase()?.id===caseId)context.refreshCommercial();}}
  };
  dialog.querySelector('[data-close]').onclick=()=>order?closeInline():dialog.close();
  const closeInline=()=>{closeReview();if(!locked&&!context.signal?.aborted)store();reviewController?.abort();dialog.remove();context.signal?.removeEventListener('abort',abort);if((refreshOnClose||registeredHere)&&!sending&&!context.signal?.aborted)void context.refreshCommercial();};
  const abort=()=>{if(order)closeInline();else if(dialog.open)dialog.close();};context.signal?.addEventListener('abort',abort,{once:true});
  dialog.addEventListener('close',()=>{context.signal?.removeEventListener('abort',abort);if(quoteUrl)URL.revokeObjectURL(quoteUrl);if(!locked&&!context.signal?.aborted)store();dialog.remove();if((refreshOnClose||registeredHere&&!locked)&&!context.signal?.aborted&&context.getCurrentCase()?.id===caseId){const result=context.refreshCommercial();if(sending)pendingRefresh=Promise.resolve(result).catch(()=>{});}},{once:true});
  renderFiles();if(missing.length)store();if(!order)dialog.showModal();return dialog;
}

export function openConfirmationComposer(options) {
  return openCommercialComposer({...options,purpose:'confirmation'});
}
