import {escape} from './model.mjs';
import {encodeAttachments, validateAttachmentSizes} from './reply-state.mjs';
import {createMailReview} from './mail-review.mjs';
import { sentNotice } from './send-completion.mjs';

const errors={intake_follow_up_not_linkable:'保存済みの初回返信とGmailの一致を確認できません。',login_required:'認証を確認できません。再ログイン後にプレビューしてください。',preview_expired:'プレビューの有効期限が切れました。もう一度プレビューしてください。',body_required:'本文を入力してください（20,000文字以内）。',attachment_limit:'添付は合計3 MiB以内の空でないファイルを選択してください。',invalid_reply_binding:'返信元・宛先の一致を確認できません。返信元を選び直してください。',send_already_attempted:'この内容の送信は試行済みです。再送せず送信履歴を確認してください。',send_lock_unavailable:'二重送信防止の記録を利用できません。送信は停止しています。',invalid_reply_cc:'CCは選択したメールの参加者だけを指定できます。',send_outcome_unknown:'送信結果UNKNOWN。再送せず、送信記録とGmail履歴を確認してください。'};
Object.assign(errors,{
  reply_case_closed:'この案件は終了しています。最新の案件状態を確認してください。',
  closed_reply_not_authorized:'対応対象の返信が変わりました。最新のメールと対応状態を確認してください。',
  invalid_confirmation:'送信前の確認が無効になりました。もう一度プレビューしてください。',
  rate_limited:'送信を受け付けられませんでした。少し待ってからプレビューしてください。',
  case_reply_unresolved:'この案件で結果を確認できていない送信があります。送信履歴を確認してください。',
  reply_protocol_unavailable:'送信に必要な確認を取得できませんでした。画面を更新してからプレビューしてください。'
});
errors.send_cancelled='送信取消済み（未送信）。内容を編集し、再度プレビューできます。';
export function createReplyComposer({state,readHistory}){
  let detach=()=>{};
  function mount(host){
    detach();if(!host)return;
    host.innerHTML=`<div class="notice" data-reply-notice role="status" aria-live="polite" hidden><span data-reply-notice-text></span> <button type="button" class="lightbtn" data-reply-recheck hidden>履歴を読取再確認</button></div><section class="reply-composer" aria-label="メール返信Composer" hidden>
      <div class="reply-heading"><h2>メールに返信</h2><button type="button" class="lightbtn" data-reply-close>閉じる（本文は保持）</button></div>
      <p class="hint">${state.readOnly?'閲覧専用です。プレビューは表示確認用のサンプルです。':'選択したメールと同じスレッドに返信します。プレビュー後、送信内容を確認して最終送信するまで送信されません。'}</p>
      <p data-reply-source class="reply-source"></p><p data-reply-status role="status" aria-live="polite"></p><button type="button" class="action quiet" data-reply-cancel-send hidden>送信を取り消す</button><button type="button" class="action quiet" data-reply-refresh-status hidden>送信状況を確認</button>
      <div data-reply-editor><div class="reply-fields"><label>To<input data-reply-to readonly autocomplete="off"></label><label>CC（選択メールの参加者のみ）<input data-reply-cc type="text" autocomplete="off"></label></div>
      <label>件名<input data-reply-subject readonly></label>
      <label>本文<textarea data-reply-body rows="8" maxlength="20000"></textarea></label>
      <label>添付ファイル<input data-reply-files type="file" multiple></label><p class="hint">合計3 MiBまで。受信メールの添付は自動で付け直しません。</p><ul data-reply-files-list></ul>
      <ul data-reply-missing-files></ul><p class="hint" data-reply-draft-status hidden></p>
      <div class="inlinebtns"><button type="button" class="action blue" data-reply-preview>プレビュー</button><button type="button" class="action quiet" data-reply-history>送信履歴を確認</button>
      <button type="button" class="lightbtn" data-reply-discard>下書きを破棄</button></div></div>
      <section class="reply-preview" data-reply-preview-box hidden><div class="reply-heading"><h3 tabindex="-1">送信前プレビュー</h3>
      <button type="button" class="lightbtn" data-reply-edit>編集に戻る</button></div><p data-reply-preview-meta></p><iframe data-reply-frame title="ARA-TECH返信メールのプレビュー" sandbox="allow-same-origin" referrerpolicy="no-referrer" tabindex="-1"></iframe><ul data-reply-preview-files></ul>
      <label class="reply-confirm"><input type="checkbox" data-reply-confirm> 宛先・返信元・本文・添付を確認しました</label><button type="button" class="action blue" data-reply-send disabled>確認した内容で送信する</button></section>
      <div data-reply-history-result></div></section>`;
    const q=s=>host.querySelector(s),panel=q('.reply-composer'),review=createMailReview(q('[data-reply-frame]'));
    let renderedToken=null, filesRevision=0;
    if(state.readOnly){
      q('.reply-confirm').hidden=true;
      q('[data-reply-send]').hidden=true;
      q('[data-reply-history]').hidden=true;
    }
    q('[data-reply-body]').oninput=e=>state.edit('body',e.target.value);
    q('[data-reply-cc]').oninput=e=>state.edit('cc',e.target.value);
    q('[data-reply-files]').onchange=async e=>{
      const c=state.get().caseId,source=state.get().source,version=++filesRevision;
      const current=()=>version===filesRevision&&state.get().caseId===c&&state.get().source===source;
      const picked=[...e.target.files];e.target.value='';
      state.returnToEdit();
      try{
        const files=await encodeAttachments(picked);
        if(!current())return;
        const combined=[...state.get().attachments,...files];
        validateAttachmentSizes(combined);
        state.edit('attachments',combined);
      }catch{if(current())state.attachmentError();}
    };
    q('[data-reply-preview]').onclick=()=>state.preview();q('[data-reply-close]').onclick=()=>state.close();
    q('[data-reply-confirm]').onchange=e=>state.confirm(e.target.checked);q('[data-reply-send]').onclick=()=>state.send();
    q('[data-reply-history]').onclick=()=>state.history(readHistory);
    q('[data-reply-cancel-send]').onclick=()=>state.cancelSend();
    q('[data-reply-refresh-status]').onclick=()=>state.refreshSendStatus();
    q('[data-reply-recheck]').onclick=()=>state.retrySent();
    q('[data-reply-edit]').onclick=()=>{state.returnToEdit();q('[data-reply-body]').focus();};
    q('[data-reply-discard]').onclick=()=>{
      if(window.confirm('この案件の返信の下書きを破棄しますか？')){state.discardDraft();q('[data-reply-body]').focus();}
    };
    const unsubscribe=state.subscribe(s=>{
      const sent=s.phase==='sent',unverified=s.phase==='sent-unverified',refreshing=s.phase==='sent-refreshing';
      q('[data-reply-notice]').hidden=!(sent||unverified||refreshing);
      q('[data-reply-notice-text]').textContent=sentNotice(s.phase);
      q('[data-reply-recheck]').hidden=!unverified;q('[data-reply-recheck]').disabled=refreshing;
      panel.hidden=!s.open;
      if(!s.open){q('[data-reply-body]').value=s.body;q('[data-reply-cc]').value=s.cc;q('[data-reply-to]').value='';q('[data-reply-subject]').value='';q('[data-reply-files]').value='';q('[data-reply-files-list]').innerHTML='';q('[data-reply-missing-files]').innerHTML='';q('[data-reply-preview-box]').hidden=true;review.clear();q('[data-reply-confirm]').checked=false;q('[data-reply-send]').disabled=true;renderedToken=null;return;}
      const sending=state.pending(s.caseId),ctx=s.context;
      q('[data-reply-cancel-send]').hidden=!state.canCancel();
      q('[data-reply-cancel-send]').disabled=Boolean(s.cancelling);
      q('[data-reply-refresh-status]').hidden=state.readOnly||!state.blocked()||state.canCancel();
      q('[data-reply-source]').textContent=`返信元：${s.source?.subject||'件名未提供'} / スレッド ${s.source?.gmail_thread_id||''} / メール ${s.source?.gmail_message_id||''}`;
      q('[data-reply-to]').value=ctx?.recipient||'返信先を確認中…';q('[data-reply-subject]').value=ctx?.subject||'';
      for(const field of ['body','cc']){const el=q('[data-reply-'+field+']');if(el.value!==s[field])el.value=s[field];el.disabled=sending||state.readOnly;}
      q('[data-reply-history]').disabled=sending;q('[data-reply-files]').disabled=sending||state.readOnly;q('[data-reply-close]').disabled=s.phase==='sending'||refreshing;q('[data-reply-close]').textContent=s.receipt?'閉じる':'閉じる（本文は保持）';
      q('[data-reply-files-list]').innerHTML=s.attachments.map((a,i)=>`<li>${escape(a.filename)}（${Math.ceil(a.size/1024)} KB） <button type="button" class="lightbtn" data-remove-file="${i}" ${sending?'disabled':''}>外す</button></li>`).join('');
      for(const b of host.querySelectorAll('[data-remove-file]'))b.onclick=()=>state.edit('attachments',s.attachments.filter((_,i)=>i!==Number(b.dataset.removeFile)));
      q('[data-reply-missing-files]').innerHTML=s.missingAttachments.map((a,i)=>
        `<li>${escape(a.filename)}（${Math.ceil(a.size/1024)} KB・再読込後は再選択が必要）<button type="button" data-pick-again>再指定</button> <button type="button" class="lightbtn" data-remove-missing="${i}" aria-label="${escape(a.filename)} の添付情報を外す">外す</button></li>`).join('');
      for(const b of host.querySelectorAll('[data-pick-again]')){
        b.disabled=sending||state.readOnly;b.onclick=()=>q('[data-reply-files]').click();
      }
      for(const b of host.querySelectorAll('[data-remove-missing]')){
        b.disabled=sending;
        b.onclick=()=>state.edit('missingAttachments',s.missingAttachments.filter((_,i)=>i!==Number(b.dataset.removeMissing)));
      }
      const draftStatus=q('[data-reply-draft-status]');
      draftStatus.textContent=s.missingAttachments.length?'復元したのは添付情報だけです。元のファイルを再選択するか、一覧から外してください。':
        s.persisted===false?'ブラウザに保存できません。下書きはタブを開いている間だけ保持されます。':'';
      draftStatus.hidden=!draftStatus.textContent;
      q('[data-reply-discard]').hidden=state.readOnly||s.persisted===null;
      q('[data-reply-discard]').disabled=sending;
      q('[data-reply-preview]').disabled=!ctx||(!state.readOnly&&!s.body.trim())||Boolean(s.missingAttachments.length)||sending||['preview-loading','context-loading'].includes(s.phase)||(!state.readOnly&&state.blocked());
      const message=unverified?'送信済み・履歴更新未確認。再送せず、履歴を読取再確認してください。':refreshing?'送信済みです。履歴を確認中…':s.phase==='context-loading'?'返信先・スレッドの紐付けを確認中…':s.phase==='preview-loading'?'プレビューを確認中…':s.phase==='sending'?(s.deliveryStatus==='reserved'?'送信準備中':'送信結果を確認中'):sent?'送信しました':!state.readOnly&&state.blocked()?'送信結果不明。配送結果を確認してください。':s.error?(errors[s.error]||'返信先・認証・通信状態を確認できません。送信していません。'):state.readOnly?'登録済みの宛先と件名を確認できます。':s.phase==='ready'?'プレビューと添付を確認し、チェックを入れてから最終送信してください。':'本文を編集してプレビューしてください。返信元を変えても本文は保持されます。';
      q('[data-reply-status]').textContent=message;
      q('[data-reply-preview-box]').hidden=!s.preview;
      q('[data-reply-editor]').hidden=Boolean(s.preview);
      q('[data-reply-edit]').disabled=sending;
      q('[data-reply-confirm]').checked=s.confirmed;q('[data-reply-confirm]').disabled=sending;q('[data-reply-send]').disabled=!state.canSend();
      if(s.preview){const p=s.preview;q('[data-reply-preview-meta]').textContent=`To: ${p.recipient} / CC: ${p.cc_addresses.join(', ')||'なし'} / 件名: ${p.subject}`;
        const previewKey=p.confirmation_token||p.html;
        if(renderedToken!==previewKey){review.show(p.html);renderedToken=previewKey;q('[data-reply-preview-box] h3').focus();}
        q('[data-reply-preview-files]').innerHTML=p.attachments.map(a=>`<li>${escape(a.filename)}（${Math.ceil(a.size/1024)} KB）</li>`).join('');
      }else if(renderedToken){review.clear();renderedToken=null;}
      const h=s.history;q('[data-reply-history-result]').innerHTML=!h?'':h.loading?'<p>送信履歴を読取確認中…</p>':h.error?'<p>履歴を取得できませんでした。UNKNOWNは解除せず、再送しないでください。</p>':`<h3>保存済み送信記録・Gmail履歴</h3><p class="hint">読取確認です。同期・確認済み化・再送は行いません。</p>${h.messages.map(m=>`<p>${escape(m.sent_at||'日時未取得')} ${escape(m.subject||'')} / ${escape(m.gmail_message_id)}</p>`).join('')||'<p>取得範囲に送信記録なし。未送信の証明ではありません。</p>'}<p>監査記録 ${h.audit.length}件 / ${escape(h.status||'取得状態未確認')}</p>`;
    });
    detach=()=>{++filesRevision;unsubscribe();review.dispose();};
  }
  return {mount,detach(){detach();}};
}
