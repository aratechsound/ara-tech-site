'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { prepareCommercialDraft, prepareConfirmationDraft, LINK_MARKER } = require('../api/_pa-confirmation-draft.cjs');

const file = (filename, mime_type, bytes) => ({ filename, mime_type, data: Buffer.from(bytes).toString('base64url') });
const quoteBytes = Buffer.from('%PDF-1.4\nfixture');
const input = {
  caseId: '11111111-1111-4111-8111-111111111111', estimateId: '22222222-2222-4222-8222-222222222222',
  documentId: '33333333-3333-4333-8333-333333333333',
  estimateSha256: crypto.createHash('sha256').update(quoteBytes).digest('hex'),
  recipient: 'new-contact@example.test', subject: '変更した件名', body: '自由な本文\n二行目',
  quote: file('見積.pdf', 'application/pdf', quoteBytes),
  additionalAttachments: [file('資料.pdf', 'application/pdf', 'one'), file('資料.pdf', 'application/pdf', 'two'), file('表.csv', 'text/csv', 'a,b')]
};
const prepared = prepareConfirmationDraft(input);
const estimateOnly=prepareCommercialDraft({...input,purpose:'estimate'});
const invoiceOnly=prepareCommercialDraft({...input,purpose:'invoice'});
assert.equal(estimateOnly.bodyTemplate,input.body);
assert.equal(invoiceOnly.bodyTemplate,input.body);
assert.notEqual(invoiceOnly.fingerprint,estimateOnly.fingerprint);
assert.equal(estimateOnly.attachments.length,prepared.attachments.length);
assert.notEqual(estimateOnly.fingerprint,prepared.fingerprint);
assert.throws(()=>prepareCommercialDraft({...input,purpose:'unknown'}),/invalid_composer_purpose/u);
assert.equal(prepared.recipient, 'new-contact@example.test');
assert.equal(prepared.subject, '変更した件名');
assert.ok(prepared.bodyTemplate.startsWith('自由な本文\n二行目'));
assert.equal(prepared.bodyTemplate.split(LINK_MARKER).length - 1, 1);
assert.deepEqual(prepared.manifest.map(x => x.role), ['estimate', 'reference', 'reference', 'reference']);
assert.equal(prepared.manifest[1].filename, prepared.manifest[2].filename);
assert.notEqual(prepared.manifest[1].sha256, prepared.manifest[2].sha256);
for (const change of [
  { recipient: 'other@example.test' }, { subject: '別件名' }, { body: '変更' },
  { estimateId: '44444444-4444-4444-8444-444444444444' },
  { additionalAttachments: input.additionalAttachments.slice(1) },
  { additionalAttachments: [...input.additionalAttachments].reverse() }
]) assert.notEqual(prepareConfirmationDraft({ ...input, ...change }).fingerprint, prepared.fingerprint);
assert.throws(() => prepareConfirmationDraft({ ...input, body: LINK_MARKER }), /invalid_confirmation_body/u);
assert.throws(() => prepareConfirmationDraft({ ...input, recipient: 'a@example.test\nBcc: other@example.test' }), /invalid_header/u);
assert.throws(() => prepareConfirmationDraft({ ...input, quote: file('見積.pdf', 'application/pdf', 'different') }), /document_identity_mismatch/u);
assert.throws(() => prepareConfirmationDraft({ ...input, caseId: 'bad' }), /invalid_confirmation_identity/u);
const many = Array.from({ length: 11 }, (_, i) => file(`資料${i}.txt`, 'text/plain', String(i)));
assert.equal(prepareConfirmationDraft({ ...input, additionalAttachments: many }).attachments.length, 12);
assert.throws(() => prepareConfirmationDraft({ ...input, additionalAttachments: [file('large.bin', 'application/octet-stream', Buffer.alloc(3 * 1024 * 1024))] }), /reply_attachments_too_large/u);
console.log('PAUI-132 confirmation draft: PASS');
