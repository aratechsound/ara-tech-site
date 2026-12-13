import {encodeAttachments,validateAttachmentSizes} from '../pa-ui/js/reply-state.mjs';
import {remainingDraftAttachments} from '../pa-ui/js/mail-drafts.mjs';

// Session-only drafts: attachment bytes are never silently reconstructed after reload.
const drafts = new Map();
const text = (node, value) => { node.textContent = String(value ?? ''); };

// Both estimate-only and formal-order messages use this editor. The caller
// supplies the purpose-specific, server-validated preview and send operations.
export function openCommercialComposer({context, estimate, registerEstimate, preview, send, purpose='confirmation'}) {
  if (!['confirmation','estimate','invoice'].includes(purpose)) throw Error('invalid_composer_purpose');
  const formal=purpose==='confirmation';
  const invoice=purpose==='invoice',documentLabel=invoice?'請求書':'見積';
  const caseId=context.case.id;
  if (context.signal?.aborted || context.getCurrentCase()?.id !== caseId) return null;
  const draft=formal?context.confirmationDraft:invoice?context.invoiceDraft:context.estimateDraft;
  const draftKey=`${purpose}:${caseId}`;
  const saved=draft?.read() || drafts.get(draftKey) || {recipient:context.case.email || '',subject:`【ARA-TECH】${formal?'正式受注確認':invoice?'請求書':'お見積り'}｜${context.case.event_name || ''}`.slice(0,240),body:formal?'お世話になっております。\n見積書と正式受注の内容をご確認ください。':`お世話になっております。\n${invoice?'請求書':'見積書'}をご確認ください。`,attachments:[]};
  const dialog=document.createElement('dialog');
  dialog.className='pa-commercial-dialog';
  dialog.setAttribute('aria-label',formal?'正式受注メールを作成':invoice?'請求書メールを作成':'見積メールを作成');
  dialog.innerHTML=`<form method="dialog"><h2>${formal?'正式受注メールを作成':invoice?'請求書メールを作成':'見積メールを作成'}</h2>
    <div data-editor><label class="field">To<input name="recipient" type="email" required autocomplete="off"></label>
    <label class="field">件名<input name="subject" maxlength="240" required></label>
    <label class="field">本文<textarea name="body" maxlength="19000" rows="8"></textarea></label>
    <p data-estimate></p><fieldset data-original hidden><legend>対象見積を登録</legend>
    <label class="field">見積PDF原本<input name="quoteFile" type="file" accept="application/pdf,.pdf"></label>
    <label class="field">税込見積金額（円）<input name="quoteAmount" type="number" min="1" step="1"></label>
    <iframe title="選択した見積原本" referrerpolicy="no-referrer" hidden></iframe>
    <label><input name="quoteMatched" type="checkbox">PDF原本と税込金額が一致することを確認しました</label>
    <button type="button" data-register disabled>見積原本を登録</button></fieldset>
    <label class="field">参考資料を追加<input name="files" type="file" multiple></label>
    <p class="hint">${documentLabel}原本を含め、添付は合計3 MiBまでです。${formal?'確認ページのリンクは自動で付けます。':''}</p><ul data-files></ul><ul data-missing></ul><p class="hint" data-draft-status hidden></p>
    <button type="button" data-preview>送信内容を確認</button></div>
    <section data-review hidden><h3>送信前の確認</h3><p data-recipient></p><p data-subject></p><p data-quote></p>
    ${formal?'<p>確認リンクは発行時に自動で入ります。</p>':''}<pre data-body></pre><ul data-review-files></ul>
    <details ${formal?'':'hidden'}><summary>キャンセル・支払条件を確認</summary><pre data-terms></pre></details>
    <button type="button" data-edit>編集に戻る</button>
    <label><input type="checkbox" name="confirmed">宛先・件名・本文・添付・${documentLabel}を確認しました</label>
    <button type="submit" data-send disabled>確認した内容で送信する</button></section>
    <p role="status" aria-live="polite"></p><button type="button" data-close>閉じる</button></form>`;
  document.body.append(dialog);
  const form=dialog.querySelector('form'), field=form.elements, editor=dialog.querySelector('[data-editor]'),review=dialog.querySelector('[data-review]');
  const status=dialog.querySelector('[role=status]'),sendButton=dialog.querySelector('[data-send]');
  const previewButton=dialog.querySelector('[data-preview]');
  let files=[...saved.attachments], missing=[...(saved.missingAttachments||[])], persisted=saved.persisted, revision=0, snapshot=null, busy=false, sending=false, locked=false, operationId=null;
  let currentEstimate=estimate || null, quoteUrl=null, registeredHere=false, refreshOnClose=false, pendingRefresh=null;
  field.recipient.value=saved.recipient;field.subject.value=saved.subject;field.body.value=saved.body;
  const original=dialog.querySelector('[data-original]'),quoteFrame=original.querySelector('iframe'),registerButton=dialog.querySelector('[data-register]');
  const renderEstimate=()=>{original.hidden=Boolean(currentEstimate);text(dialog.querySelector('[data-estimate]'),currentEstimate?`対象${documentLabel}：第${currentEstimate.revision_number}版 ${currentEstimate.original_filename || ''}`:`対象${documentLabel}が未登録です。原本を登録してください。`);};
  renderEstimate();
  const message=value=>text(status,value);
  const store=()=>{
    const value={recipient:field.recipient.value,subject:field.subject.value,body:field.body.value,attachments:files,missingAttachments:missing};
    if(draft)persisted=draft.save(value);else drafts.set(draftKey,value);
    const hint=dialog.querySelector('[data-draft-status]');
    text(hint,missing.length?'添付情報だけが復元されました。ファイルを再選択するか、一覧から外してください。':persisted===false?'下書きを保存できません。タブを閉じると内容が失われます。':'');hint.hidden=!hint.textContent;
  };
  const invalidate=()=>{revision++;snapshot=null;field.confirmed.checked=false;sendButton.disabled=true;review.hidden=true;editor.hidden=false;message('');store();};
  const renderFiles=()=>{
    const list=dialog.querySelector('[data-files]');list.replaceChildren();
    files.forEach((file,index)=>{const li=document.createElement('li'),remove=document.createElement('button');
      text(li,`${file.filename}（${Math.ceil(file.size/1024)} KB） `);remove.type='button';text(remove,'削除');
      remove.setAttribute('aria-label',`${file.filename}を削除`);remove.onclick=()=>{files.splice(index,1);invalidate();renderFiles();};li.append(remove);list.append(li);});
    const missingList=dialog.querySelector('[data-missing]');missingList.replaceChildren();
    missing.forEach((file,index)=>{const li=document.createElement('li'),remove=document.createElement('button');
      text(li,`${file.filename}（再選択が必要） `);remove.type='button';text(remove,'外す');remove.setAttribute('aria-label',`${file.filename}の添付情報を外す`);
      remove.onclick=()=>{missing.splice(index,1);invalidate();renderFiles();};li.append(remove);missingList.append(li);});
    previewButton.disabled=Boolean(missing.length)||busy;
  };
  for(const control of [field.recipient,field.subject,field.body])control.addEventListener('input',invalidate);
  const updateQuoteGate=()=>{field.quoteMatched.checked=false;registerButton.disabled=true;};
  field.quoteFile.addEventListener('change',()=>{
    updateQuoteGate();if(quoteUrl)URL.revokeObjectURL(quoteUrl);quoteUrl=null;
    const file=field.quoteFile.files?.[0];quoteFrame.hidden=!file;
    if(file){quoteUrl=URL.createObjectURL(new Blob([file],{type:'application/pdf'}));quoteFrame.src=quoteUrl;}
  });
  field.quoteAmount.addEventListener('input',updateQuoteGate);
  field.quoteMatched.addEventListener('change',()=>{registerButton.disabled=!field.quoteMatched.checked;});
  registerButton.onclick=async()=>{
    if(busy||locked||!field.quoteMatched.checked||!registerEstimate)return;
    const file=field.quoteFile.files?.[0],amount=Number(field.quoteAmount.value);
    if(!file||!/\.pdf$/iu.test(file.name)||!file.size||file.size>1500000||!Number.isSafeInteger(amount)||amount<1){message('PDF原本と正しい税込金額を指定してください。');return;}
    busy=true;original.disabled=true;message('見積原本を登録しています…');
    try{
      const result=await registerEstimate({file,amount});
      if(context.signal?.aborted||context.getCurrentCase()?.id!==caseId)return;
      currentEstimate={...result,original_filename:file.name};registeredHere=true;renderEstimate();invalidate();message('見積原本を登録しました。メールの編集を続けてください。');
    }catch(error){message(`見積原本を登録できません：${error.message}`);}
    finally{busy=false;original.disabled=false;}
  };
  field.files.addEventListener('change',async()=>{
    const version=++revision,picked=[...field.files.files];field.files.value='';
    try{const added=await encodeAttachments(picked);if(version!==revision||context.signal?.aborted)return;
      validateAttachmentSizes([...files,...added]);files.push(...added);missing=remainingDraftAttachments(missing,added);invalidate();renderFiles();
    }catch{message('添付は空でないファイルを選び、見積原本を含め合計3 MiB以内にしてください。');}
  });
  previewButton.onclick=async()=>{
    if(busy||locked||missing.length||!form.reportValidity())return;
    if(!currentEstimate){message('先にこの画面で見積原本と金額を確認・登録してください。');return;}
    const version=++revision;busy=true;previewButton.disabled=true;message('送信内容を確認しています…');
    const payload={recipient:field.recipient.value,subject:field.subject.value,body:field.body.value,attachments:files};
    try{
      if(new TextEncoder().encode(JSON.stringify(payload)).length>4_350_000)throw Error('request_too_large');
      const result=await preview(payload);
      if(version!==revision||context.signal?.aborted||context.getCurrentCase()?.id!==caseId)return;
      snapshot={payload,model:result};operationId=null;editor.hidden=true;review.hidden=false;
      text(dialog.querySelector('[data-recipient]'),`To：${result.recipient}`);text(dialog.querySelector('[data-subject]'),`件名：${result.subject}`);
      text(dialog.querySelector('[data-quote]'),`対象${documentLabel}：第${result.estimate.revision_number}版 ${result.estimate.original_filename}／${Number(result.estimate.amount_minor).toLocaleString('ja-JP')}円（税込）`);
      text(dialog.querySelector('[data-body]'),result.body);text(dialog.querySelector('[data-terms]'),formal?`${result.terms.cancellation_terms}\n\n${result.terms.payment_terms}`:'');
      const list=dialog.querySelector('[data-review-files]');list.replaceChildren();result.attachments.forEach(item=>{const li=document.createElement('li');text(li,`${item.filename}（${Math.ceil(item.size/1024)} KB）`);list.append(li);});
      message('');review.querySelector('h3').tabIndex=-1;review.querySelector('h3').focus();
    }catch(error){message(error.message==='case_details_incomplete'?'正式受注確認には、案件名・開催日・会場・依頼概要・担当者の入力が必要です。案件の基本情報を確認してください。':error.message==='request_too_large'?'添付を含むデータが大きすぎます。添付を減らしてください。':error.message==='reply_attachments_too_large'?`${documentLabel}原本を含む添付の合計が3 MiBを超えています。添付を減らしてください。`:`確認できません：${error.message}`);}
    finally{busy=false;previewButton.disabled=Boolean(missing.length);}
  };
  dialog.querySelector('[data-edit]').onclick=()=>{invalidate();field.body.focus();};
  field.confirmed.onchange=()=>{sendButton.disabled=!field.confirmed.checked||!snapshot||busy||locked;};
  form.onsubmit=async event=>{
    event.preventDefault();if(!snapshot||!field.confirmed.checked||busy||locked)return;
    busy=true;sending=true;refreshOnClose=true;sendButton.disabled=true;dialog.querySelector('[data-edit]').disabled=true;operationId ||= crypto.randomUUID();
    message('送信結果を確認しています…');
    try{
      const result=await send({...snapshot.payload,preview_fingerprint:snapshot.model.fingerprint,operation_id:operationId});
      locked=true;
      if(result.state==='sent'){draft?.clear();drafts.delete(draftKey);refreshOnClose=true;message(result.readback_pending?'送信済みです。履歴への反映を確認中です。':'送信しました。');}
      else message('送信結果を確認できません。再送せず、この案件の配送履歴を確認してください。');
    }catch(error){locked=true;message(error.message==='stale_confirmation_preview'?'内容が変更されています。画面を閉じ、最新状態を確認してください。':'送信結果を確認できません。再送せず、この案件の配送履歴を確認してください。');}
    finally{busy=false;sending=false;if(!dialog.isConnected&&!context.signal?.aborted&&context.getCurrentCase()?.id===caseId){if(pendingRefresh)await pendingRefresh;if(!context.signal?.aborted&&context.getCurrentCase()?.id===caseId)context.refreshCommercial();}}
  };
  dialog.querySelector('[data-close]').onclick=()=>dialog.close();
  const abort=()=>{if(dialog.open)dialog.close();};context.signal?.addEventListener('abort',abort,{once:true});
  dialog.addEventListener('close',()=>{context.signal?.removeEventListener('abort',abort);if(quoteUrl)URL.revokeObjectURL(quoteUrl);if(!locked&&!context.signal?.aborted)store();dialog.remove();if((refreshOnClose||registeredHere&&!locked)&&!context.signal?.aborted&&context.getCurrentCase()?.id===caseId){const result=context.refreshCommercial();if(sending)pendingRefresh=Promise.resolve(result).catch(()=>{});}},{once:true});
  renderFiles();if(missing.length)store();dialog.showModal();return dialog;
}

export function openConfirmationComposer(options) {
  return openCommercialComposer({...options,purpose:'confirmation'});
}
