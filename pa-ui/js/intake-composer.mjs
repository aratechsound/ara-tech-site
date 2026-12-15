import {encodeAttachments, validateAttachmentSizes} from './reply-state.mjs';
import {remainingDraftAttachments} from './mail-drafts.mjs';
import {createMailReview} from './mail-review.mjs';

export const followUpType = 'content_hearing_follow_up';

const attachmentLabel = (name, size) => name + '（' + Math.ceil(size / 1024) + ' KB）';
const maxIntakeRequestBytes = 4_400_000;

export function checkIntakeRequestSize(inquiryId, draft, action, confirmationToken) {
  const payload = {
    action, inquiry_id: inquiryId, expected_recipient: draft.recipient,
    subject: draft.subject, body: draft.body, attachments: draft.attachments,
    ...(confirmationToken && {confirmation_token: confirmationToken})
  };
  if (new TextEncoder().encode(JSON.stringify(payload)).length > maxIntakeRequestBytes) {
    throw Error('intake_request_too_large');
  }
}

export function createIntakeComposer({inquiry, draft, requestPreview, send, close}) {
  const form = document.createElement('form');
  form.className = 'reply-composer';
  form.setAttribute('aria-label', 'お問い合わせへの返信');
  form.innerHTML = `<div class="reply-heading"><h2>お問い合わせへの返信</h2>
    <button type="button" class="lightbtn" data-intake-close>閉じる（下書きは保持）</button></div>
    <div data-intake-editor><label>宛先<input type="email" name="recipient" readonly></label>
    <label>件名<input name="subject" maxlength="240" required></label>
    <label>本文<textarea name="body" rows="8" maxlength="20000" required></textarea></label>
    <label>添付ファイル（合計3 MiBまで）<input name="files" type="file" multiple></label>
    <ul data-intake-files></ul>
    <ul data-intake-missing-files></ul><p class="hint" data-intake-draft-status hidden></p>
    <div class="inlinebtns"><button type="button" class="action blue" data-intake-preview>プレビュー</button>
      <button type="button" class="lightbtn" data-intake-discard>下書きを破棄</button></div></div>
    <section class="reply-preview" data-intake-review hidden>
      <div class="reply-heading"><h3 tabindex="-1">送信前プレビュー</h3>
        <button type="button" class="lightbtn" data-intake-edit>編集に戻る</button></div><p data-intake-address></p>
      <iframe title="お問い合わせへの返信プレビュー" sandbox="allow-same-origin" referrerpolicy="no-referrer" tabindex="-1"></iframe>
      <ul data-intake-preview-files></ul>
      <label class="reply-confirm"><input type="checkbox" name="confirmed"> 宛先・件名・本文・添付を確認しました</label>
      <button type="submit" class="action blue" disabled>確認した内容で送信する</button>
    </section><p role="status" hidden></p>`;
  const {recipient, subject, body, files, confirmed} = form.elements;
  const preview = form.querySelector('[data-intake-preview]');
  const review = form.querySelector('[data-intake-review]');
  const submit = form.querySelector('[type=submit]');
  const status = form.querySelector('[role=status]');
  const saved = draft?.read();
  const defaultSubject = ('お問い合わせについて｜' + inquiry.inquiry_number).slice(0, 240);
  recipient.value = (inquiry.email || '').trim();
  subject.value = saved?.subject ?? defaultSubject;
  body.value = saved?.body ?? '';
  const mailReview = createMailReview(review.querySelector('iframe'));
  const editor = form.querySelector('[data-intake-editor]');
  form.disposePreview=mailReview.dispose;
  const filesList = form.querySelector('[data-intake-files]');
  const missingList = form.querySelector('[data-intake-missing-files]');
  const draftStatus = form.querySelector('[data-intake-draft-status]');
  const previewFiles = form.querySelector('[data-intake-preview-files]');
  let selectedFiles = [...(saved?.attachments || [])];
  let missingFiles = [...(saved?.missingAttachments || [])];
  let persisted = saved?.persisted;
  let snapshot;
  let revision = 0;
  let previewing = false;
  const message = text => {
    status.textContent = text;
    status.hidden = !text;
  };
  const invalidate = () => {
    revision++;
    previewing = false;
    snapshot = null;
    mailReview.clear();
    previewFiles.replaceChildren();
    review.hidden = true;
    editor.hidden = false;
    confirmed.checked = false;
    submit.disabled = true;
    message('');
  };
  form.cancelPreview=()=>{if(snapshot||previewing)invalidate();};
  const showDraftStatus = () => {
    draftStatus.textContent = missingFiles.length
      ? '復元したのは添付情報だけです。元のファイルを再選択するか、一覧から外してください。'
      : persisted===false?'ブラウザに保存できません。下書きはタブを開いている間だけ保持されます。':'';
    draftStatus.hidden = !draftStatus.textContent;
    form.querySelector('[data-intake-discard]').hidden = persisted===undefined && !selectedFiles.length && !missingFiles.length;
  };
  const saveDraft = () => {
    if (draft) persisted = draft.save({subject:subject.value,body:body.value,attachments:selectedFiles,missingAttachments:missingFiles});
    showDraftStatus();
  };
  const showFiles = () => {
    filesList.replaceChildren(...selectedFiles.map((file, index) => {
      const item = document.createElement('li');
      item.textContent = attachmentLabel(file.name, file.size) + ' ';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'lightbtn';
      remove.textContent = '外す';
      remove.setAttribute('aria-label', file.name + ' を外す');
      remove.onclick = () => {
        selectedFiles.splice(index, 1);
        invalidate();
        saveDraft();
        showFiles();
        files.focus();
      };
      item.append(remove);
      return item;
    }));
    missingList.replaceChildren(...missingFiles.map((file,index)=>{
      const item=document.createElement('li');
      item.textContent=attachmentLabel(file.filename,file.size)+'（再読込でファイルが失われたため再選択が必要） ';
      const remove=document.createElement('button');
      const retry=document.createElement('button');
      retry.type='button';retry.textContent='再指定';retry.onclick=()=>files.click();item.append(retry);
      remove.type='button';remove.className='lightbtn';remove.textContent='外す';
      remove.setAttribute('aria-label',file.filename+' の添付情報を外す');
      remove.onclick=()=>{
        missingFiles=missingFiles.filter((_,position)=>position!==index);
        invalidate();saveDraft();showFiles();files.focus();
      };
      item.append(remove);
      return item;
    }));
    try {
      validateAttachmentSizes(selectedFiles);
      preview.disabled = Boolean(missingFiles.length);
    } catch {
      preview.disabled = true;
      message('添付は空でないファイルを合計3 MiB以内で選択してください。');
    }
  };
  files.onchange = () => {
    const picked=[...files.files];
    selectedFiles=[...selectedFiles,...picked];
    missingFiles=remainingDraftAttachments(missingFiles,picked);
    files.value = '';
    invalidate();saveDraft();
    showFiles();
  };
  subject.oninput = body.oninput = () => { invalidate();saveDraft(); };
  form.querySelector('[data-intake-close]').onclick = close;
  form.querySelector('[data-intake-edit]').onclick = () => { invalidate(); body.focus(); };
  form.querySelector('[data-intake-discard]').onclick = () => {
    if (!window.confirm('この案件の初回返信の下書きを破棄しますか？')) return;
    draft?.clear();persisted=undefined;selectedFiles=[];missingFiles=[];
    subject.value=defaultSubject;body.value='';invalidate();showFiles();showDraftStatus();body.focus();
  };
  preview.onclick = async () => {
    if (missingFiles.length) return;
    invalidate();
    if (!form.reportValidity() || !subject.value.trim() || !body.value.trim()) {
      message('件名と本文を入力してください。');
      return;
    }
    const draft = {recipient:recipient.value, subject:subject.value.trim(), body:body.value.trim()};
    const requestRevision = revision;
    previewing = true;
    message('プレビューを取得しています…');
    try {
      const encoded = await encodeAttachments(selectedFiles);
      if (revision !== requestRevision || !form.isConnected) return;
      draft.attachments = encoded.map(({filename, mime_type, data}) => ({filename, mime_type, data}));
      checkIntakeRequestSize(inquiry.id, draft, 'preview_content_hearing');
      const result = await requestPreview(draft);
      if (revision !== requestRevision || !form.isConnected) return;
      if (typeof result.html !== 'string' || !result.html || result.recipient !== draft.recipient ||
          result.subject !== draft.subject || typeof result.confirmation_token !== 'string' || !result.confirmation_token ||
          !(Date.parse(result.expires_at) > Date.now()) || !Array.isArray(result.attachments) ||
          result.attachments.length !== encoded.length ||
          result.attachments.some((attachment, i) => !attachment.filename || attachment.size !== encoded[i].size)) {
        throw Error('preview_unavailable');
      }
      checkIntakeRequestSize(inquiry.id, draft, 'send_content_hearing_confirmed', result.confirmation_token);
      mailReview.show(result.html);
      previewFiles.replaceChildren(...result.attachments.map(attachment => {
        const item = document.createElement('li');
        item.textContent = attachmentLabel(attachment.filename, attachment.size);
        return item;
      }));
      snapshot = {...draft, confirmationToken:result.confirmation_token, expiresAt:Date.parse(result.expires_at)};
    } catch (error) {
      if (revision === requestRevision) {
        previewing=false;
        message(error.message === 'intake_request_too_large'
          ? '添付を含む送信データが上限を超えています。添付を減らして再度確認してください。'
          : 'プレビューを表示できません。宛先と内容を確認してください。');
      }
      return;
    }
    previewing=false;
    message('');
    form.querySelector('[data-intake-address]').textContent = snapshot.recipient + ' ／ ' + snapshot.subject;
    editor.hidden = true;
    review.hidden = false;
    review.querySelector('h3').focus();
  };
  showFiles();
  showDraftStatus();
  confirmed.onchange = () => { submit.disabled = !confirmed.checked; };
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled || !snapshot || !confirmed.checked) return;
    if (snapshot.expiresAt <= Date.now()) {
      invalidate();
      message('プレビューの有効期限が切れました。もう一度プレビューしてください。');
      return;
    }
    const payload = snapshot;
    invalidate();
    for (const control of form.elements) control.disabled = true;
    message('送信中です…');
    try {
      const result = await send(payload);
      message(result.delivery.status === 'sent' ? '送信しました。' : '送信結果を確認できません。配送記録を確認してください。');
    } catch (error) {
      if (error.message === 'follow_up_recipient_changed') {
        message('登録済みの宛先が変わりました。画面を再読み込みして確認してください。');
      } else if (['invalid_action','invalid_input'].includes(error.message)) {
        message('送信要求が受け付けられませんでした。画面を開き直してから確認してください。');
      } else if (error.beforeDispatch||['invalid_confirmation','content_hearing_prepare_failed'].includes(error.message)) {
        for (const control of form.elements) control.disabled = false;
        submit.disabled = true;
        message(error.message === 'content_hearing_prepare_failed'
          ? '添付付きメールの送信準備に失敗しました。接続を確認し、もう一度プレビューしてください。'
          : error.message === 'rate_limited'?'送信を受け付けられませんでした。少し待ってからプレビューしてください。'
          : '送信内容を確認できませんでした。もう一度プレビューしてください。');
      } else if (error.message === 'send_already_attempted') {
        message('この案件の送信は試行済みです。配送記録を確認してください。');
      } else {
        message('送信結果を確認できません。配送記録を確認してください。');
      }
    } finally {
      form.querySelector('[data-intake-close]').disabled = false;
    }
  };
  return form;
}
