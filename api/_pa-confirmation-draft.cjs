'use strict';

// Pure draft preparation only. It neither authorizes a case nor delivers mail.
// Callers must obtain the quote from the selected case revision on the server.
const crypto = require('node:crypto');
const mail = require('./_pa-mail.cjs');

const LINK_MARKER = '{{CONFIRMATION_URL}}';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const EMAIL = /^[^\s@<>(),;:"\[\]\\]+@[^\s@<>(),;:"\[\]\\]+\.[^\s@<>(),;:"\[\]\\]+$/u;
const sha = value => crypto.createHash('sha256').update(value).digest('hex');

const actionLabel='正式発注のお手続きはこちら';
const orderSubject=event=>'【ARA-TECH】'+String(event||'ご依頼分').trim().replace(/[\r\n]+/g,' ').slice(0,192)+' 正式発注のお手続きのお願い';
function orderNotice(input,rental=false){
  const text=String(input||'').replace(/\r\n?/g,'\n').trim();
  if(/(?:\/pa-contract\.html#|(?:機材レンタル)?確認ページ：|正式発注のお手続きはこちら：)/u.test(text))throw Error('invalid_confirmation_body');
  const lead='添付の見積書は、下の確認ページでもご覧いただけます。';
  const steps='お見積り内容と'+(rental?'レンタルのご利用条件':'ご利用条件')+'をご確認のうえ、確認欄にチェックを入れ、確認者氏名を入力してください。';
  const finish='「この内容で正式に依頼する」を選び、最終確認画面で送信してください。メールへのご返信だけでは、正式発注のお手続きは完了しません。';
  const rows=text.split('\n').filter(t=>![lead,steps,finish,'見積書と正式受注の内容をご確認ください。','見積書と機材レンタル契約の内容をご確認ください。','正式受注の内容と条件は、次の確認ページからご確認ください。','機材レンタル契約の内容と条件は、次の確認ページからご確認ください。'].includes(t.trim()));
  let split=rows.findIndex((s,i)=>/^(?:(?:引き続き|どうぞ|何卒|以上、)?よろしくお願い(?:いた|致)?します[。！!]?|(?:それでは|今後とも)よろしく.*|敬具|--+|[─━]{3,}|ARA-TECH(?:\s+[^。]{1,18})?|荒殿(?:\s*竜一)?|(?:TEL|Email|公式LINE|LINE)[:：].*)$/iu.test(s.trim())&&!rows[i+1]?.trim().endsWith('様'));
  if(split<0)split=rows.length;
  const head=rows.slice(0,split).join('\n').trim();
  let tail=rows.slice(split).join('\n').trim();
  // Remove a repeated company-only signature immediately before the system footer.
  tail=tail.replace(/(?:^|\n)ARA-TECH\s*$/u,'').trim();
  return [head,lead+'\n'+steps+'\n'+finish+'\n'+actionLabel+'：'+LINK_MARKER,tail||'どうぞよろしくお願いいたします。'].filter(Boolean).join('\n\n');
}

function prepareCommercialDraft({ purpose, caseId, estimateId, documentId, estimateSha256, recipient, subject, body, quote, additionalAttachments = [], contractType, originalFormat=false }) {
  if (!['confirmation','estimate','invoice'].includes(purpose)) throw Error('invalid_composer_purpose');
  if (![caseId, estimateId, documentId].every(id => UUID.test(String(id || '')))
      || !/^[0-9a-f]{64}$/u.test(String(estimateSha256 || ''))) throw Error('invalid_confirmation_identity');
  const to = mail.cleanHeader(recipient, 320);
  if (!EMAIL.test(to)) throw Error('invalid_confirmation_recipient');
  const title = mail.cleanHeader(subject, 240);
  const input = String(body ?? '').replace(/\r\n?/gu, '\n').trim();
  if (input.includes(LINK_MARKER)) throw Error('invalid_confirmation_body');
  // The system-owned section is separate from the editable message, so the
  // owner cannot accidentally remove the link when editing their own text.
  const rental = contractType === 'EQUIPMENT_RENTAL';
  const description = rental ? '機材レンタル契約' : '正式受注';
  const bodyTemplate = mail.cleanBody(purpose === 'confirmation' && !originalFormat ? orderNotice(input,rental) : purpose === 'confirmation' ? `${input}${input ? '\n\n' : ''}${description}の内容と条件は、次の確認ページからご確認ください。\n${rental?'機材レンタル':''}確認ページ：${LINK_MARKER}` : input);
  if (purpose==='confirmation' && !originalFormat && mail.normalizeCustomerBody(bodyTemplate).split(LINK_MARKER).length!==2) throw Error('invalid_confirmation_body');
  if (!Array.isArray(additionalAttachments)) throw Error('invalid_reply_attachment');
  const attachments = mail.normalizeReplyAttachments([quote, ...additionalAttachments]);
  if (attachments[0].mime_type !== 'application/pdf'
      || sha(Buffer.from(attachments[0].data, 'base64url')) !== estimateSha256) throw Error('document_identity_mismatch');
  const manifest = attachments.map(({ filename, mime_type, data, size }, index) => ({
    role: index === 0 ? 'estimate' : 'reference', filename, mime_type, size,
    sha256: sha(Buffer.from(data, 'base64url'))
  }));
  const authority = { version: 1, purpose, case_id: caseId, estimate_id: estimateId, document_id: documentId,
    estimate_sha256: estimateSha256, recipient: to, subject: title, body_template: bodyTemplate, attachments: manifest };
  return { recipient: to, subject: title, bodyTemplate, attachments, manifest,
    fingerprint: sha(Buffer.from(JSON.stringify(authority), 'utf8')) };
}

function prepareConfirmationDraft(input) { return prepareCommercialDraft({ ...input, purpose: 'confirmation' }); }

module.exports = { orderSubject, orderNotice, prepareCommercialDraft, prepareConfirmationDraft, LINK_MARKER };
