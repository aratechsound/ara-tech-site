import {encodeAttachments, validateAttachmentSizes} from './reply-state.mjs';

export const followUpType = 'content_hearing_follow_up';

const attachmentLabel = (name, size) => name + '（' + Math.ceil(size / 1024) + ' KB）';

export function createIntakeComposer({inquiry, requestPreview, send, close}) {
  const form = document.createElement('form');
  form.className = 'reply-composer';
  form.setAttribute('aria-label', 'お問い合わせへの返信');
  form.innerHTML = `<div class="reply-heading"><h2>お問い合わせへの返信</h2>
    <button type="button" class="lightbtn" data-intake-close>閉じる</button></div>
    <label>宛先<input type="email" name="recipient" readonly></label>
    <label>件名<input name="subject" maxlength="240" required></label>
    <label>本文<textarea name="body" rows="8" maxlength="20000" required></textarea></label>
    <label>添付ファイル（最大10件・合計3 MiB）<input name="files" type="file" multiple></label>
    <ul data-intake-files></ul>
    <div class="inlinebtns"><button type="button" class="action blue" data-intake-preview>プレビュー</button></div>
    <section class="reply-preview" data-intake-review hidden>
      <h3>送信前プレビュー</h3><p data-intake-address></p>
      <iframe title="お問い合わせへの返信プレビュー" sandbox="" referrerpolicy="no-referrer"></iframe>
      <ul data-intake-preview-files></ul>
      <label class="reply-confirm"><input type="checkbox" name="confirmed"> 宛先・件名・本文・添付を確認しました</label>
      <button type="submit" class="action blue" disabled>確認した内容で送信する</button>
    </section><p role="status" hidden></p>`;
  const {recipient, subject, body, files, confirmed} = form.elements;
  const preview = form.querySelector('[data-intake-preview]');
  const review = form.querySelector('[data-intake-review]');
  const submit = form.querySelector('[type=submit]');
  const status = form.querySelector('[role=status]');
  recipient.value = inquiry.email.trim();
  subject.value = ('お問い合わせについて｜' + inquiry.inquiry_number).slice(0, 240);
  const frame = review.querySelector('iframe');
  const filesList = form.querySelector('[data-intake-files]');
  const previewFiles = form.querySelector('[data-intake-preview-files]');
  let selectedFiles = [];
  let snapshot;
  let revision = 0;
  const message = text => {
    status.textContent = text;
    status.hidden = !text;
  };
  const invalidate = () => {
    revision++;
    snapshot = null;
    frame.removeAttribute('srcdoc');
    previewFiles.replaceChildren();
    review.hidden = true;
    confirmed.checked = false;
    submit.disabled = true;
    message('');
  };
  const showFiles = () => {
    invalidate();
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
        showFiles();
        files.focus();
      };
      item.append(remove);
      return item;
    }));
    try {
      validateAttachmentSizes(selectedFiles);
      preview.disabled = false;
    } catch {
      preview.disabled = true;
      message('添付は空でないファイル10件・合計3 MiB以内です。超過した添付を外してください。');
    }
  };
  files.onchange = () => {
    selectedFiles.push(...files.files);
    files.value = '';
    showFiles();
  };
  subject.oninput = body.oninput = invalidate;
  form.querySelector('[data-intake-close]').onclick = close;
  preview.onclick = async () => {
    invalidate();
    if (!form.reportValidity() || !subject.value.trim() || !body.value.trim()) {
      message('件名と本文を入力してください。');
      return;
    }
    const draft = {recipient:recipient.value, subject:subject.value.trim(), body:body.value.trim()};
    const requestRevision = revision;
    message('プレビューを取得しています…');
    try {
      const encoded = await encodeAttachments(selectedFiles);
      if (revision !== requestRevision || !form.isConnected) return;
      draft.attachments = encoded.map(({filename, mime_type, data}) => ({filename, mime_type, data}));
      const result = await requestPreview(draft);
      if (revision !== requestRevision || !form.isConnected) return;
      if (typeof result.html !== 'string' || !result.html || result.recipient !== draft.recipient ||
          result.subject !== draft.subject || typeof result.confirmation_token !== 'string' || !result.confirmation_token ||
          !(Date.parse(result.expires_at) > Date.now()) || !Array.isArray(result.attachments) ||
          result.attachments.length !== encoded.length ||
          result.attachments.some((attachment, i) => !attachment.filename || attachment.size !== encoded[i].size)) {
        throw Error('preview_unavailable');
      }
      frame.srcdoc = result.html;
      previewFiles.replaceChildren(...result.attachments.map(attachment => {
        const item = document.createElement('li');
        item.textContent = attachmentLabel(attachment.filename, attachment.size);
        return item;
      }));
      snapshot = {...draft, confirmationToken:result.confirmation_token, expiresAt:Date.parse(result.expires_at)};
    } catch {
      if (revision === requestRevision) message('プレビューを表示できません。宛先と内容を確認してください。');
      return;
    }
    message('');
    form.querySelector('[data-intake-address]').textContent = snapshot.recipient + ' ／ ' + snapshot.subject;
    review.hidden = false;
    confirmed.focus();
  };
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
      } else if (['invalid_confirmation','content_hearing_prepare_failed'].includes(error.message)) {
        for (const control of form.elements) control.disabled = false;
        submit.disabled = true;
        message(error.message === 'content_hearing_prepare_failed'
          ? '添付付きメールの送信準備に失敗しました。接続を確認し、もう一度プレビューしてください。'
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
