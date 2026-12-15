'use strict';

// Pure draft preparation only. It neither authorizes a case nor delivers mail.
// Callers must obtain the quote from the selected case revision on the server.
const crypto = require('node:crypto');
const mail = require('./_pa-mail.cjs');

const LINK_MARKER = '{{CONFIRMATION_URL}}';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const EMAIL = /^[^\s@<>(),;:"\[\]\\]+@[^\s@<>(),;:"\[\]\\]+\.[^\s@<>(),;:"\[\]\\]+$/u;
const sha = value => crypto.createHash('sha256').update(value).digest('hex');

function prepareCommercialDraft({ purpose, caseId, estimateId, documentId, estimateSha256, recipient, subject, body, quote, additionalAttachments = [], contractType }) {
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
  const bodyTemplate = mail.cleanBody(purpose === 'confirmation' ? `${input}${input ? '\n\n' : ''}${description}の内容と条件は、次の確認ページからご確認ください。\n${rental?'機材レンタル':''}確認ページ：${LINK_MARKER}` : input);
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

module.exports = { prepareCommercialDraft, prepareConfirmationDraft, LINK_MARKER };
