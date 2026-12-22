const crypto = require('node:crypto');
const mail = require('./_pa-mail.cjs');
const gmail = require('./_pa-gmail.cjs');
const pdf = require('./_pa-contract-pdf.cjs');
const estimateAmount = require('./_pa-estimate-amount.cjs');
const { CONTRACT_DELIVERIES, requireContractOperations } = require('./_pa-contract-operations.cjs');
const { issuanceTermsV4 } = require('./_pa-contract-terms.cjs');
const { canonicalAssetKey } = require('./_pa-portal-candidates.cjs');
const { requirePaCase } = require('./_ara-case.cjs');
const { allowsOrderConfirmation, confirmationTerms } = require('./_pa-contract-paui164.cjs');
const { prepareCommercialDraft, prepareConfirmationDraft, orderSubject, orderNotice } = require('./_pa-confirmation-draft.cjs');

const FORMAL_SNAPSHOT_VERSION = 'PA-FORMAL-V5-20260914-1';
const PRE_ISSUE_PREVIEW_VERSION = 'PA-EST-006-PREVIEW-1';
const CUSTOMER_CONFIRMATION_TEMPLATE_VERSION = 'PA-CUSTOMER-WEB-V3.2';
const RECEIPT_TEMPLATE_VERSION = 'PA-RECEIPT-V4.1';
const CONFIRMATION_URL_PLACEHOLDER = '発行時に正式URLが入ります';
const DIRECT_CONFIRM_WITH_ESTIMATE = 'DIRECT_CONFIRM_WITH_ESTIMATE';
const LEGACY_CONFIRMATION = 'LEGACY';
const confirmationMode = (value) => {
  const mode = value == null ? LEGACY_CONFIRMATION : value;
  if (![LEGACY_CONFIRMATION, DIRECT_CONFIRM_WITH_ESTIMATE].includes(mode)) throw Error('invalid_contract');
  return mode;
};
// The confirmation outbox is also the estimate delivery authority in direct mode.
// Never create a second estimate delivery record or infer delivery from issued_at.
const estimateDelivery = (estimate, outbox, offers, recoveryEvidence, gmailMessages) => {
  const direct = outbox.filter((job) => job.job_kind === 'confirmation'
    && offers.some((offer) => offer.id === job.aggregate_id && offer.estimate_revision_id === estimate.id
      && offer.snapshot?.confirmation_mode === DIRECT_CONFIRM_WITH_ESTIMATE));
  direct.sort((a, b) => Number(offers.find(offer => offer.id === b.aggregate_id)?.version)
    - Number(offers.find(offer => offer.id === a.aggregate_id)?.version));
  const estimateJobs = outbox.filter((job) => job.job_kind === 'estimate' && job.aggregate_id === estimate.id);
  // A later confirmation attempt cannot undo a confirmed presentation of this
  // revision. Keep its first successful provider evidence; each confirmation
  // still exposes its own delivery state through the unchanged outbox rows.
  const delivered = [...direct, ...estimateJobs].filter((job) => job.state === 'sent'
    && job.provider_message_id && job.provider_thread_id
    && job.attachment_ids?.includes(estimate.document_id)
    && (job.job_kind === 'estimate' || offers.some((offer) => offer.id === job.aggregate_id
      && offer.snapshot?.estimate?.document_id === estimate.document_id)))
    .map((job) => ({ ...job, sent_at: job.finished_at || null,
      evidence_source: job.job_kind === 'estimate' ? 'estimate_outbox' : 'direct_confirmation_outbox' }));
  // Recovery can attach genuine Gmail evidence to an existing managed revision.
  // Source timestamps or matching PDF bytes alone never establish delivery.
  for (const proof of recoveryEvidence) {
    if (proof.inquiry_id !== estimate.inquiry_id || proof.estimate_revision_id !== estimate.id
      || !proof.gmail_message_id || !proof.gmail_attachment_id || !proof.source_sent_at) continue;
    delivered.push({ id: null, state: 'sent', estimate_revision_id: estimate.id,
      provider_message_id: proof.gmail_message_id,
      provider_thread_id: gmailMessages.find((message) => message.gmail_message_id === proof.gmail_message_id)?.gmail_thread_id || null,
      finished_at: proof.source_sent_at, sent_at: proof.source_sent_at,
      evidence_source: 'gmail_recovery', delivery_evidence_id: proof.id });
  }
  delivered.sort((a, b) => Date.parse(a.sent_at || a.created_at) - Date.parse(b.sent_at || b.created_at));
  const pending = direct[0] || estimateJobs[0] || null;
  return delivered[0] || (pending?.state === 'sent'
    ? { ...pending, state: 'unknown', sent_at: null, evidence_source: null }
    : pending);
};
const deliveryConflicts = (job, { operationId, estimateId, confirmationId, offers }) => {
  const related = (operationId && job.operation_id === operationId)
    || (job.job_kind === 'estimate' && job.aggregate_id === estimateId)
    || (['confirmation', 'confirmation_reminder'].includes(job.job_kind)
      && (job.aggregate_id === confirmationId
        || offers.some((offer) => offer.id === job.aggregate_id && offer.estimate_revision_id === estimateId)));
  return related && (['processing', 'unknown'].includes(job.state)
    || job.delivery_state === 'unknown_after_provider_start'
    || ((job.state === 'failed' || (job.state === 'cancelled' && job.last_error_code === 'confirmation_revoked')) && job.provider_request_started
      && (!job.provider_response_received || job.provider_http_status >= 500
        || (job.provider_http_status >= 200 && job.provider_http_status < 300))));
};
const LEGACY_CONFIRMATION_RECOVERY_AUTHORITY = Object.freeze({
  case_id: '21073084-a71f-4892-b97d-7717aeda0672',
  offer_id: '53084cdf-90fc-45fc-8bc1-e0c27cbafc4f',
  outbox_id: 'a74497c3-9ce1-453f-ae55-c950391fb30d',
  recipient: 'tonokun@gmail.com',
  estimate_id: '68752534-c548-4424-84c5-703e4710d7d1',
  document_id: '3c50acae-eddf-47fd-890b-dcede24919bb',
  revision_number: 2,
  amount_minor: 198550,
  currency: 'JPY',
  filename: '見積書 2026.09.11 龍姫湖まつり（改訂）.pdf',
  mime_type: 'application/pdf',
  byte_size: 82851,
  sha256: '79d0357eb94d7c9aeb81e0d1621aa9119242c76cd0f3ed3f0d7456d879972f6a'
});
const confirmationBodyTemplate = (inquiry, mode = LEGACY_CONFIRMATION) => {
  const contact = String(inquiry.contact_name || inquiry.customer_name || 'ご担当者').trim().replace(/\s*様\s*$/u, '');
  const request = mode === DIRECT_CONFIRM_WITH_ESTIMATE
    ? '御見積書を添付しております。\n内容およびキャンセル条件・お支払条件等をご確認いただき、正式受注確認ページより正式なご依頼をお願いいたします。'
    : '対象のお見積り、キャンセル・変更条件、お支払期限をご確認ください。';
  return `${contact} 様\n\nお世話になっております。\nARA-TECHの荒殿です。\n\n「${String(inquiry.event_name || '').trim()}」の正式受注確認をご案内いたします。\n${request}\n\n確認ページ：{{CONFIRMATION_URL}}\n\nご不明な点や調整が必要な事項がございましたら、正式依頼の前にこのメールへご返信ください。\n\nよろしくお願いいたします。\n\nARA-TECH\n荒殿`;
};

function specialNotes(input) {
  const raw=input.special_notes??'';
  if(typeof raw!=='string')throw Error('invalid_special_notes');
  const value=raw.replace(/\r\n?|\u2028|\u2029/gu,'\n').replace(/\t/gu,'    ').trim();
  if(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\ud800-\udfff]/u.test(value)||value.length>4000)
    throw Error('invalid_special_notes');
  return value;
}

const SAFE = new Set([
  'invalid_special_notes',
  'not_authorized', 'case_unavailable', 'commercial_state_changed',
  'legacy_confirmation_reconciliation_required', 'post_contract_change_required',
  'delivery_outcome_unresolved', 'document_identity_mismatch', 'invalid_estimate',
  'estimate_delivery_not_confirmed', 'estimate_not_found', 'confirmation_already_active',
  'contract_already_accepted', 'invalid_contract', 'invalid_confirmation', 'accepted_contract_immutable', 'case_details_incomplete',
  'archived_receipt_missing', 'invalid_confirmation_replacement', 'replacement_target_changed', 'confirmation_delivery_in_progress',
  'confirmation_send_owner_approval_required', 'confirmation_send_authority_changed',
  'revoke_reason_required', 'invalid_revision_start', 'outbox_not_found', 'outbox_busy',
  'outbox_unknown_requires_reconciliation', 'outbox_lease_changed', 'invalid_outbox_result',
  'mail_outcome_unknown',
  'invalid_settlement', 'settlement_not_ready', 'contract_not_found', 'invalid_billing',
  'invalid_billing_mail', 'due_date_evidence_required', 'invoice_document_not_allowed', 'billing_revision_changed',
  'billing_not_open', 'invalid_payment', 'payment_not_found', 'invalid_payment_adjustment', 'invalid_refund', 'refund_exceeds_overpayment', 'invalid_cancellation_settlement', 'cancellation_already_recorded', 'cancellation_settlement_immutable',
  'accepted_contract_required', 'billing_already_exists',
  'case_not_ready_to_close', 'invoice_not_sent', 'payment_balance_not_zero',
  'reopen_reason_required', 'case_reopen_not_allowed', 'mail_adapter_not_configured', 'fake_adapter_requires_local_db',
  'outbox_key_not_configured', 'outbox_secret_invalid', 'invalid_commercial_request',
  'invalid_reply_cc', 'invalid_estimate_recovery', 'amount_extraction_mismatch', 'estimate_amount_review_required', 'idempotency_payload_mismatch',
  'invalid_confirmation_identity', 'invalid_confirmation_recipient', 'invalid_confirmation_body', 'invalid_reply_attachment', 'reply_attachments_too_large', 'invalid_header', 'invalid_body', 'pa_only_operation', 'confirmation_read_unavailable',
  'estimate_correction_reason_required', 'estimate_not_recoverable', 'estimate_already_corrected',
  'invalid_confirmation_reminder', 'confirmation_not_remindable',
  'confirmation_reminder_secret_unavailable', 'invalid_change_proposal',
  'change_proposal_already_active', 'change_agreement_evidence_required',
  'change_proposal_not_found', 'change_already_agreed', 'change_not_agreeable',
  'change_proposal_not_sent', 'change_after_billing_not_allowed', 'unresolved_change_orders', 'settlement_amount_mismatch',
  'commercial_history_immutable'
  ,'invalid_payment_basis','payment_basis_changed','confirmation_carry_not_allowed','invalid_payment_confirmation','payment_confirmation_review_required','confirmation_cancel_reason_required','payment_confirmation_not_found','invalid_business_completion','case_attention_unresolved','business_completion_required'
  ,'stale_confirmation_preview', 'contract_type_required', 'contract_dates_incomplete', 'contract_terms_identity_mismatch',
  'rental_year_required', 'rental_dates_unreadable', 'rental_dates_mismatch', 'invalid_production_e2e_test', 'production_e2e_test_not_found',
  'production_e2e_test_already_archived', 'production_e2e_failpoint_already_used',
  'production_e2e_delivery_not_found', 'production_e2e_duplicate_delivery',
  'production_e2e_delivery_mismatch', 'production_e2e_recovery_blocked'
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const uuid = (value) => {
  const result = String(value || '');
  if (!UUID.test(result)) throw Error('invalid_commercial_request');
  return result;
};
const object = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('invalid_commercial_request');
  return value;
};
const text = (value, max, optional = false) => {
  const result = String(value || '').trim();
  if ((!optional && !result) || result.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(result)) {
    throw Error('invalid_commercial_request');
  }
  return result || null;
};
const integer = (value, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < min || result > max) throw Error('invalid_commercial_request');
  return result;
};
const canonical = (value) => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left.localeCompare(right))) : item);
const jsonbKeyOrder = (left, right) => Buffer.byteLength(left) - Buffer.byteLength(right) || Buffer.compare(Buffer.from(left), Buffer.from(right));
const postgresJsonbText = (value) => {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(postgresJsonbText).join(', ') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort(jsonbKeyOrder)
    .map((key) => JSON.stringify(key) + ': ' + postgresJsonbText(value[key])).join(', ') + '}';
  throw Error('production_e2e_recovery_blocked');
};
const legacyRecoveryBlocked = (reason) => {
  const error = Error('production_e2e_recovery_blocked');
  Object.defineProperty(error, 'recoveryReason', { value: reason, enumerable: false });
  throw error;
};
const sameValue = (left, right) => canonical(left) === canonical(right);
// Exact persisted terms schema authored by pa_v5_issue_confirmation in
// 20260914100000_pa_est_005a_confirmation_snapshot_compat.sql.
// Generator-only calendar/presentation metadata is not part of that stored object.
// Do not infer keys from a stored payload: missing/extra/changed fields must fail.
const FORMAL_V5_PERSISTED_TERMS_KEYS = Object.freeze([
  'terms_version', 'payment_terms', 'payment_due_date', 'payment_summary',
  'banking_day_treatment', 'transfer_fee_terms', 'cancellation_terms', 'cancellation_bands',
  'weather_change_terms', 'invoice_terms', 'payment_consult_terms', 'business_terms',
  'other_terms_sections', 'terms_text'
]);
const formalV5PersistedTerms = (generated) => {
  if (!generated || typeof generated !== 'object' || Array.isArray(generated)
    || FORMAL_V5_PERSISTED_TERMS_KEYS.some((key) => !Object.prototype.hasOwnProperty.call(generated, key)
      || generated[key] === undefined || generated[key] === null)) {
    legacyRecoveryBlocked('terms_schema_mismatch');
  }
  return Object.fromEntries(FORMAL_V5_PERSISTED_TERMS_KEYS.map((key) => [key, generated[key]]));
};
const assertLegacyConfirmationRecovery = (evidence, authority = LEGACY_CONFIRMATION_RECOVERY_AUTHORITY) => {
  const fail = (reason) => legacyRecoveryBlocked(reason);
  const { metadata, job, offers, tokens, contracts, offer, estimate, document, inquiry, state, actorId, legacyPreview } = evidence;
  if (!metadata || metadata.state !== 'active' || metadata.test_case_id !== authority.case_id
    || metadata.test_estimate_id !== authority.estimate_id || metadata.test_document_id !== authority.document_id
    || String(metadata.allowed_recipient || '').trim().toLowerCase() !== authority.recipient || metadata.source_estimate_sha !== authority.sha256) fail('identity_mismatch');
  if (!job || job.id !== authority.outbox_id || job.inquiry_id !== authority.case_id || job.aggregate_id !== authority.offer_id
    || job.job_kind !== 'confirmation' || String(job.recipient || '').trim().toLowerCase() !== authority.recipient
    || job.reply_binding?.delivery_mode !== 'standalone_production_e2e') fail('identity_mismatch');
  if (!offer || offer.id !== authority.offer_id || offer.inquiry_id !== authority.case_id || Number(offer.version) !== 1
    || offer.estimate_revision_id !== authority.estimate_id || !offer.snapshot || !offer.snapshot_sha256
    || !Array.isArray(offers) || offers.length !== 1 || offers[0].id !== authority.offer_id) fail('offer_authority_mismatch');
  const offerExpiry = Number(new Date(offer.expires_at));
  if (!Number.isFinite(offerExpiry) || offerExpiry <= Date.now()) fail('offer_not_active');
  const activeTokens = (tokens || []).filter((token) => token.state === 'active');
  if (activeTokens.length !== 1 || activeTokens[0].offer_id !== authority.offer_id
    || metadata.created_by !== actorId || offer.issued_by !== actorId || evidence.customerUrlTokenHashMatches !== true
    || evidence.customerUrlAuthorityMatches !== true || !job.secret_envelope) fail('customer_token_authority_mismatch');
  if (!Array.isArray(contracts) || contracts.length !== 0) fail('contract_exists');
  if (job.state !== 'failed' || job.delivery_state !== 'failed_before_provider'
    || job.failure_phase !== 'preview_validation' || job.failure_code !== 'invalid_confirmation'
    || job.provider_request_started !== false || job.provider_response_received !== false || job.provider_http_status != null
    || job.provider_message_id != null || job.provider_thread_id != null || job.sent_at != null) fail('provider_already_started');
  if (evidence.gmailSentCount !== 0) fail('gmail_sent_exists');
  if (!estimate || estimate.id !== authority.estimate_id || estimate.inquiry_id !== authority.case_id
    || estimate.document_id !== authority.document_id || Number(estimate.revision_number) !== authority.revision_number
    || Number(estimate.amount_minor) !== authority.amount_minor || estimate.currency !== authority.currency
    || state?.current_estimate_revision_id !== authority.estimate_id) fail('estimate_authority_mismatch');
  if (!document || document.id !== authority.document_id || document.inquiry_id !== authority.case_id
    || document.original_filename !== authority.filename || document.mime_type !== authority.mime_type
    || Number(evidence.documentByteSize) !== authority.byte_size || evidence.documentComputedSha !== authority.sha256
    || document.sha256 !== authority.sha256) fail('document_authority_mismatch');
  if (!Array.isArray(job.attachment_ids) || job.attachment_ids.length !== 1 || job.attachment_ids[0] !== authority.document_id
    || offer.quote_sha256 !== authority.sha256 || evidence.offerQuoteComputedSha !== authority.sha256
    || Number(evidence.offerQuoteByteSize) !== authority.byte_size || evidence.offerQuoteMatchesDocument !== true) fail('frozen_estimate_mismatch');
  if (pdf.sha(Buffer.from(postgresJsonbText(offer.snapshot), 'utf8')) !== offer.snapshot_sha256) fail('snapshot_hash_mismatch');
  const expectedTerms = issuanceTermsV4(String(inquiry?.event_date || ''));
  const snapshot = offer.snapshot;
  if (!inquiry || String(inquiry.email || '').trim().toLowerCase() !== authority.recipient || !String(inquiry.internal_memo || '').startsWith('[TEST] 2026龍姫湖まつり 正式受注E2E')
    || snapshot.snapshot_schema_version !== FORMAL_SNAPSHOT_VERSION
    || snapshot.case?.event_name !== String(inquiry.event_name || '').trim()
    || snapshot.case?.event_date !== String(inquiry.event_date || '')
    || snapshot.case?.event_time !== (String(inquiry.event_time || '').trim() || null)
    || snapshot.case?.venue !== String(inquiry.venue || '').trim()
    || snapshot.case?.service_scope !== String(inquiry.request_summary || '').trim()
    || snapshot.recipient !== String(inquiry.email || '').trim()
    || snapshot.estimate?.estimate_id !== authority.estimate_id || snapshot.estimate?.document_id !== authority.document_id
    || snapshot.estimate?.revision_number !== authority.revision_number || snapshot.estimate?.amount_minor !== authority.amount_minor
    || snapshot.estimate?.currency !== authority.currency || snapshot.estimate?.original_filename !== authority.filename
    || snapshot.estimate?.mime_type !== authority.mime_type || snapshot.estimate?.sha256 !== authority.sha256
    || snapshot.quote?.filename !== authority.filename || snapshot.quote?.mime_type !== authority.mime_type
    || snapshot.quote?.sha256 !== authority.sha256 || Number(snapshot.quote?.size) !== authority.byte_size
    || snapshot.customer_acknowledgement?.estimate_revision_id !== authority.estimate_id
    || Number(snapshot.customer_acknowledgement?.amount_minor) !== authority.amount_minor
    || !sameValue(snapshot.conditions || {}, estimate.conditions_snapshot || {})
    || !sameValue(snapshot.terms, formalV5PersistedTerms(expectedTerms))
    || snapshot.payment_due_date !== expectedTerms.payment_due_date
    || job.subject !== metadata.source_confirmation_subject
    || job.body_text !== confirmationBodyTemplate(inquiry)) fail('business_authority_mismatch');
  if (!legacyPreview?.expired || legacyPreview.attachment_count !== 0
    || legacyPreview.attachments_hash !== gmail.EMPTY_REPLY_ATTACHMENTS_HASH) fail('legacy_preview_mismatch');
  return {
    eligible: true,
    reasons: ['legacy_preview_expired', 'legacy_attachment_manifest_mismatch'],
    same_offer: true, same_customer_token: true, same_customer_url: true, same_frozen_snapshot: true
  };
};
const fromBytea = (value) => {
  if (typeof value !== 'string' || !/^\\x[0-9a-f]+$/iu.test(value)) throw Error('document_identity_mismatch');
  return Buffer.from(value.slice(2), 'hex');
};
const emailAddress=value=>String(value||'').trim().match(/<?([^<>\s,;]+@[^<>\s,;]+)>?/u)?.[1]?.toLowerCase()||'';
const deliveryFailureDetails = (error, trace = {}) => {
  const rawCode = String(error?.message || '');
  const failureCode = /^[a-z][a-z0-9_]{0,99}$/u.test(rawCode) ? rawCode : 'unexpected_delivery_failure';
  const inferredResponse = /^gmail_send_/u.test(failureCode);
  const providerRequestStarted = Boolean(trace.provider_request_started || inferredResponse);
  const providerResponseReceived = Boolean(trace.provider_response_received || inferredResponse);
  const providerHttpStatus = Number.isInteger(trace.provider_http_status)
    ? trace.provider_http_status
    : Number(failureCode.match(/^gmail_send_([1-5][0-9]{2})$/u)?.[1]) || null;
  const deliveryState = !providerRequestStarted
    ? 'failed_before_provider'
    : providerResponseReceived ? 'failed_after_provider_response' : 'unknown_after_provider_start';
  const state = deliveryState === 'unknown_after_provider_start' ? 'unknown' : 'failed';
  const safeMessages = {
    invalid_confirmation: '送信内容の確認情報と添付ファイルが一致しません。',
    document_identity_mismatch: '添付書類の同一性を確認できません。',
    recipient_changed: '送信先が固定時から変更されています。',
    mail_adapter_not_configured: 'メール配送設定が完了していません。',
    invalid_production_e2e_test: 'Production TEST配送の固定条件と一致しません。'
  };
  const safeMessage = safeMessages[failureCode]
    || (failureCode.startsWith('gmail_oauth_') ? 'Gmail認証に失敗しました。'
      : failureCode.startsWith('gmail_send_') ? 'Gmail APIが送信リクエストを受理しませんでした。'
        : deliveryState === 'unknown_after_provider_start' ? '送信開始後の結果を確定できません。' : 'メール配送開始前に失敗しました。');
  const phase = /^[a-z][a-z0-9_]{0,99}$/u.test(String(trace.phase || '')) ? trace.phase : 'dispatch';
  return { state, deliveryState, failureCode, safeMessage, phase, providerRequestStarted, providerResponseReceived, providerHttpStatus };
};
const isLocalUrl = (value) => {
  try {
    const host = new URL(value).hostname;
    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
  } catch {
    return false;
  }
};
const keyBytes = () => {
  const raw = String(process.env.PA_COMMERCIAL_OUTBOX_KEY || '').trim();
  let key;
  if (/^[a-f0-9]{64}$/iu.test(raw)) key = Buffer.from(raw, 'hex');
  else {
    try { key = Buffer.from(raw, 'base64'); } catch { key = Buffer.alloc(0); }
  }
  if (key.length !== 32) throw Error('outbox_key_not_configured');
  return key;
};
const encryptSecret = (plain) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBytes(), iv);
  const body = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
};
const decryptSecret = (envelope) => {
  try {
    const [version, iv, tag, body] = String(envelope || '').split('.');
    if (version !== 'v1') throw Error();
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyBytes(), Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    throw Error('outbox_secret_invalid');
  }
};

const materialCategory = (filename, fallback = 'other') => {
  const value = String(filename || '');
  if (/(見積|estimate)/iu.test(value)) return 'estimate';
  if (/(請求|invoice)/iu.test(value)) return 'invoice';
  if (/(タイム|進行|timetable|schedule)/iu.test(value)) return 'timetable';
  if (/(配置|会場|layout|stage|ステージ)/iu.test(value)) return 'layout';
  if (/(出演|artist|performer)/iu.test(value)) return 'performer';
  if (/^image\//iu.test(fallback) || /\.(?:jpe?g|png|webp)$/iu.test(value)) return 'photo';
  return fallback;
};
const gmailIdentity = (messageId, attachmentId) => messageId && attachmentId ? `gmail:${messageId}:${attachmentId}` : null;
const sourceIdentities = (item) => [item?.canonical_attachment_key, gmailIdentity(item?.source_ref?.gmail_message_id, item?.source_ref?.gmail_attachment_id)].filter(Boolean);
const commercialGmailIdentities = (item, gmailMessages) => {
  const messageId = String(item?.gmail_message_id || '');
  const storedAttachmentId = String(item?.gmail_attachment_id || '');
  if (!messageId || !storedAttachmentId) return [];
  const message = gmailMessages.find((candidate) => candidate.gmail_message_id === messageId);
  const attachments = (Array.isArray(message?.attachment_metadata) ? message.attachment_metadata : []).filter(businessAttachment);
  const exact = attachments.filter((attachment) => [attachment.id, attachment.gmail_attachment_id, attachment.part_id, attachment.gmail_part_id]
    .filter(Boolean).map(String).includes(storedAttachmentId));
  const filename = String(item.original_filename || '').trim();
  const mime = String(item.mime_type || '').toLowerCase().split(';')[0];
  const sameFile = attachments.filter((attachment) => String(attachment.filename || '').trim() === filename
    && String(attachment.mime_type || '').toLowerCase().split(';')[0] === mime);
  const matched = exact.length === 1 ? exact[0] : exact.length === 0 && sameFile.length === 1 ? sameFile[0] : null;
  if (!matched) return [];
  return [
    gmailIdentity(messageId, matched.id || matched.gmail_attachment_id),
    canonicalAssetKey(messageId, matched.part_id || matched.gmail_part_id)
  ].filter(Boolean);
};
const businessAttachment = (attachment) => {
  const filename = String(attachment?.filename || '').trim();
  const mime = String(attachment?.mime_type || '').toLowerCase().split(';')[0];
  const size = Number(attachment?.size || 0);
  if (!filename || attachment?.inline === true || /\binline\b/iu.test(String(attachment?.content_disposition || ''))) return false;
  if (/(?:^|[-_.\s])(logo|signature|署名|smime|pixel|spacer)(?:[-_.\s]|$)/iu.test(filename)) return false;
  if (mime.startsWith('image/') && size > 0 && size < 1024) return false;
  return /^(?:application\/pdf|image\/(?:jpeg|png|webp)|application\/(?:vnd\.openxmlformats-officedocument\.(?:wordprocessingml\.document|spreadsheetml\.sheet)|msword|vnd\.ms-excel))$/iu.test(mime)
    || /\.(?:pdf|jpe?g|png|webp|docx?|xlsx?)$/iu.test(filename);
};
const buildRelatedMaterials = ({ caseId, state, estimates = [], documents = [], gmailMessages = [], portalCards = [], portalVersions = [], portalPhotos = [] }) => {
  const currentDocumentId = estimates.find((item) => item.id === state?.current_estimate_revision_id)?.document_id || null;
  const cards = new Map(portalCards.map((card) => [card.id, card]));
  const seen = new Set();
  const materials = [];
  const push = (item, identities) => {
    const keys = (Array.isArray(identities) ? identities : [identities]).filter(Boolean);
    if (keys.some((identity) => seen.has(identity))) return;
    keys.forEach((identity) => seen.add(identity));
    materials.push(item);
  };
  for (const item of documents) {
    const identities = [gmailIdentity(item.gmail_message_id, item.gmail_attachment_id), ...commercialGmailIdentities(item, gmailMessages), `commercial:${item.id}`];
    const current = item.id === currentDocumentId;
    push({ material_id: `commercial:${item.id}`, case_id: caseId, source_type: 'commercial', source_id: item.id,
      category: materialCategory(item.original_filename, item.document_kind), display_title: item.original_filename,
      original_filename: item.original_filename, mime_type: item.mime_type, direction: item.source_kind === 'sent_recovery' ? 'outbound' : null,
      source_date: item.created_at, visibility: 'internal', portal_publication_state: 'unchanged', is_current: current, is_pinned: current,
      open_capability: { kind: 'commercial_document', document_id: item.id } }, identities);
  }
  for (const item of portalVersions) {
    const card = cards.get(item.card_id);
    if (!card || card.archived_at || item.archived_at) continue;
    const identities = [...sourceIdentities(item), `portal-version:${item.id}`];
    const current = card.current_version_id === item.id;
    push({ material_id: `portal-version:${item.id}`, case_id: caseId, source_type: 'portal', source_id: item.id,
      category: materialCategory(item.display_filename, card.category), display_title: card.title || item.display_filename,
      original_filename: item.display_filename, mime_type: item.mime_type, direction: item.contributor_kind === 'ara_tech' ? 'outbound' : 'inbound',
      source_date: item.source_created_at || item.created_at, visibility: card.owner_kind || item.contributor_kind || 'shared',
      portal_publication_state: current ? 'current' : 'history', is_current: current, is_pinned: current,
      open_capability: { kind: 'portal_asset', asset_kind: 'version', asset_id: item.id } }, identities);
  }
  for (const item of portalPhotos) {
    if (item.archived_at) continue;
    const identities = [...sourceIdentities(item), `portal-photo:${item.id}`];
    push({ material_id: `portal-photo:${item.id}`, case_id: caseId, source_type: 'portal', source_id: item.id,
      category: 'photo', display_title: item.caption || item.display_filename, original_filename: item.display_filename,
      mime_type: item.mime_type, direction: item.contributor_kind === 'ara_tech' ? 'outbound' : 'inbound', source_date: item.source_created_at || item.created_at,
      visibility: item.owner_kind || item.contributor_kind || 'shared', portal_publication_state: 'published', is_current: true, is_pinned: false,
      open_capability: { kind: 'portal_asset', asset_kind: 'photo', asset_id: item.id } }, identities);
  }
  for (const message of gmailMessages) {
    for (const attachment of Array.isArray(message.attachment_metadata) ? message.attachment_metadata : []) {
      if (!businessAttachment(attachment)) continue;
      const attachmentId = String(attachment.id || attachment.gmail_attachment_id || '');
      const identity = gmailIdentity(message.gmail_message_id, attachmentId);
      if (!identity) continue;
      const identities = [
        canonicalAssetKey(message.gmail_message_id, attachment.part_id || attachment.gmail_part_id),
        identity
      ];
      push({ material_id: identity, case_id: caseId, source_type: 'gmail', source_id: identity,
        category: materialCategory(attachment.filename, attachment.mime_type), display_title: attachment.filename,
        original_filename: attachment.filename, mime_type: String(attachment.mime_type || '').toLowerCase().split(';')[0], direction: message.direction,
        source_date: message.received_at || message.sent_at || message.indexed_at, visibility: 'conversation', portal_publication_state: 'not_published',
        is_current: false, is_pinned: false, open_capability: { kind: 'gmail_attachment', gmail_message_id: message.gmail_message_id, gmail_attachment_id: attachmentId } }, identities);
    }
  }
  const order = { estimate: 0, timetable: 10, layout: 20, photo: 30, performer: 40, invoice: 50, supporting: 60, other: 70 };
  return materials.sort((left, right) => Number(right.is_pinned) - Number(left.is_pinned)
    || Number(right.is_current) - Number(left.is_current) || (order[left.category] ?? 99) - (order[right.category] ?? 99)
    || String(right.source_date || '').localeCompare(String(left.source_date || '')) || left.material_id.localeCompare(right.material_id));
};

function createService({ fetchImpl = fetch, sendTransport, termsForIssue = issuanceTermsV4, createReceipt = pdf.createReceipt,
  legacyRecoveryAuthority = LEGACY_CONFIRMATION_RECOVERY_AUTHORITY } = {}) {
  const db = async (path, options = {}) => {
    const { url, serviceRoleKey } = mail.supabaseConfig();
    const response = await fetchImpl(url + '/rest/v1/' + path, {
      ...options,
      headers: {
        apikey: serviceRoleKey,
        authorization: 'Bearer ' + serviceRoleKey,
        'content-type': 'application/json',
        prefer: 'return=representation',
        ...(options.headers || {})
      }
    });
    if (!response.ok) {
      let payload;
      try { payload = await response.json(); } catch {}
      const code = String(payload?.message || '');
      throw Error(SAFE.has(code) ? code : 'service_unavailable');
    }
    return response.status === 204 ? null : response.json();
  };
  const rpc = (name, input) => db('rpc/' + name, { method: 'POST', body: JSON.stringify(input) });
  const finishOutbox = async (input) => {
    try { return await rpc('pa_v5_outbox_finish_v2', input); }
    catch (error) {
      if (error.message !== 'service_unavailable') throw error;
      return rpc('pa_v5_outbox_finish', {
        p_actor: input.p_actor, p_job: input.p_job, p_lease: input.p_lease,
        p_state: input.p_state, p_message: input.p_message, p_thread: input.p_thread, p_error: input.p_error
      });
    }
  };
  const rows = (table, params) => db(table + '?' + new URLSearchParams(params));
  const one = async (table, params) => (await rows(table, { ...params, limit: '1' }))?.[0] || null;
  const productionE2eMetadata = (caseId) => one('pa_production_e2e_tests', {
    test_case_id: 'eq.' + uuid(caseId), state: 'eq.active', select: '*'
  });

  async function confirmationMailPreview({ caseId, actor, body, attachments = [], ccAddresses = [], contentOnly = false }) {
    try {
      const render = contentOnly ? gmail.replyContentPreview : gmail.replyPreview;
      return await render({ inquiryId: caseId, actorId: actor.id, body, mode: 'confirmation', attachments, ccAddresses }, fetchImpl);
    } catch (error) {
      if (error.message !== 'gmail_thread_not_linked') throw error;
      const metadata = await productionE2eMetadata(caseId);
      if (!metadata || emailAddress(metadata.allowed_recipient) !== 'tonokun@gmail.com') throw error;
      const render = contentOnly ? gmail.standaloneContentPreview : gmail.standalonePreview;
      return render({
        inquiryId: caseId, actorId: actor.id, body, mode: 'confirmation', attachments,
        subjectOverride: metadata.source_confirmation_subject
      }, fetchImpl);
    }
  }

  async function confirmationRows(table, caseId, select) {
    const all = [];
    let beforeVersion = Infinity;
    try {
      for (;;) {
        const page = await rows(table, {
          inquiry_id: 'eq.' + caseId, select, order: 'version.desc', limit:'50',
          ...(Number.isFinite(beforeVersion) && {version:'lt.' + beforeVersion})
        });
        if (!Array.isArray(page)) throw Error('confirmation_read_unavailable');
        if (!page.length) return {rows:all,readback:'complete'};
        for (const item of page) {
          if (item.inquiry_id !== caseId || !mail.isUuid(item.id)
            || !Number.isSafeInteger(item.version) || item.version < 1 || item.version >= beforeVersion) {
            throw Error('confirmation_read_unavailable');
          }
          beforeVersion = item.version;
        }
        all.push(...page);
      }
    } catch {
      return {rows:all,readback:'unavailable'};
    }
  }

  async function confirmationHistory(caseId) {
    const [offerHistory, contractHistory] = await Promise.all([
      confirmationRows('pa_contract_offers',caseId,'id,inquiry_id,version,issued_at,expires_at,snapshot,estimate_revision_id'),
      confirmationRows('pa_contracts',caseId,'id,inquiry_id,version,confirmed_at')
    ]);
    const contracts = new Map(contractHistory.rows.map(contract=>[contract.id,contract]));
    const tokens = new Map();
    let readback = offerHistory.readback==='complete'&&contractHistory.readback==='complete'?'complete':'unavailable';
    for (let offset = 0; offset < offerHistory.rows.length; offset += 50) {
      const ids = offerHistory.rows.slice(offset,offset+50).map(offer=>offer.id);
      try {
        const page = await rows('pa_contract_tokens',{
          offer_id:`in.(${ids.join(',')})`,select:'offer_id,state',limit:String(ids.length)
        });
        if (!Array.isArray(page) || new Set(page.map(row=>row.offer_id)).size!==page.length
          || page.some(row=>!ids.includes(row.offer_id)||!['active','revoked','accepted'].includes(row.state))) {
          throw Error('confirmation_read_unavailable');
        }
        for (const row of page) tokens.set(row.offer_id,row.state);
        if (page.length !== ids.length && readback==='complete') readback='incomplete';
      } catch {
        readback='unavailable';
      }
    }
    const offers = offerHistory.rows.map(offer => {
      const contract=contracts.get(offer.id);
      const state=tokens.get(offer.id);
      if (!contract && state === 'accepted' && readback==='complete') readback='incomplete';
      return {...offer,state:contract?'accepted':state==='accepted'?'unknown':state||'unknown',
        confirmed_at:contract?.confirmed_at||null};
    });
    if (contractHistory.rows.some(contract=>!offers.some(offer=>offer.id===contract.id))&&readback==='complete'){
      readback='incomplete';
    }
    return {offers,readback};
  }

  async function caseHistory(table, caseId, orderColumn) {
    const all = [];
    let cursor;
    for (;;) {
      const page = await rows(table,{
        inquiry_id:'eq.'+caseId, select:'*', order:'id.asc', limit:'100',
        ...(cursor&&{id:'gt.'+cursor})
      });
      if (!Array.isArray(page)) throw Error('service_unavailable');
      if (!page.length) return all.sort((left,right)=>{
        if (orderColumn==='billing_number') return right.billing_number-left.billing_number;
        return String(right[orderColumn]).localeCompare(String(left[orderColumn]));
      });
      for (const item of page) {
        if (item.inquiry_id!==caseId||!mail.isUuid(item.id)||cursor&&item.id<=cursor) throw Error('service_unavailable');
        cursor=item.id;
      }
      all.push(...page);
    }
  }

  async function deskSummaries(caseId) {
    const result=[];
    let cursor;
    for (;;) {
      const page=await rows('paui114_desk_commercial_summary',{
        select:'*',order:'inquiry_id.asc',limit:'100',
        ...(caseId?{inquiry_id:'eq.'+uuid(caseId)}:cursor?{inquiry_id:'gt.'+cursor}:{})
      });
      if (!Array.isArray(page)||caseId&&page.length>1) throw Error('service_unavailable');
      if (!page.length) break;
      for (const item of page) {
        if (!mail.isUuid(item.inquiry_id)||caseId&&item.inquiry_id!==caseId||cursor&&item.inquiry_id<=cursor)
          throw Error('service_unavailable');
        cursor=item.inquiry_id;
      }
      result.push(...page);
      if(caseId||page.length<100)break;
    }
    // A bounded, case-keyed read keeps absence separate from a failed read.
    for(let offset=0;offset<result.length;offset+=100){
      const batch=result.slice(offset,offset+100),ids=batch.map(item=>item.inquiry_id);
      const [states,legacy]=await Promise.all([
        rows('paui133_payment_basis_list',{select:'inquiry_id,status,revision',inquiry_id:`in.(${ids.join(',')})`,limit:'100'}),
        rows('paui133_legacy_payment_cases',{select:'inquiry_id',inquiry_id:`in.(${ids.join(',')})`,limit:'100'})
      ]);
      if(!Array.isArray(states)||states.some(item=>!ids.includes(item.inquiry_id)||!['unconfirmed','confirmed','review'].includes(item.status))
        ||new Set(states.map(item=>item.inquiry_id)).size!==states.length||!Array.isArray(legacy)
        ||legacy.some(item=>!ids.includes(item.inquiry_id))||new Set(legacy.map(item=>item.inquiry_id)).size!==legacy.length)throw Error('service_unavailable');
      const byId=new Map(states.map(item=>[item.inquiry_id,item]));
      const legacyIds=new Set(legacy.map(item=>item.inquiry_id));
      for(const item of batch)item.payment_status=byId.get(item.inquiry_id)?.status||(legacyIds.has(item.inquiry_id)?'review':'unset');
    }
    return result;
  }

  async function deskCase(caseId) {
    const [{selectConfirmationContext, effectiveDeliveryState},{billingPayments}]=await Promise.all([
      import('../js/pa-confirmation-display.mjs'),import('../js/pa-payment-display.mjs')
    ]);
    for(let attempt=0;attempt<2;attempt++){
      const [detail,[summary]]=await Promise.all([snapshot(caseId),deskSummaries(caseId)]);
      if(!summary)throw Error('case_unavailable');
      const confirmation=selectConfirmationContext(detail);
      const billing=detail.billings.find(row=>row.state==='open')||detail.billings[0];
      const ledger=billingPayments(detail,billing);
      const deliveryState=confirmation.delivery?effectiveDeliveryState(confirmation.delivery):null;
      const currentEstimate=detail.estimates.find(row=>row.id===detail.state.current_estimate_revision_id);
      const agreedEstimate=detail.estimates.find(row=>row.id===confirmation.accepted?.estimate_revision_id);
      if(summary.case_status===detail.case_status&&Number(summary.revision)===Number(detail.state.revision)
        &&summary.current_estimate_revision_id===(detail.state.current_estimate_revision_id||null)
        &&summary.current_estimate_version===(currentEstimate?.revision_number||null)
        &&summary.accepted_contract_id===(confirmation.accepted?.id||null)
        &&summary.accepted_estimate_revision_id===(confirmation.accepted?.estimate_revision_id||null)
        &&summary.accepted_estimate_version===(agreedEstimate?.revision_number||null)
        &&summary.active_offer_id===(confirmation.active?.id||null)
        &&summary.active_estimate_revision_id===(confirmation.active?.estimate_revision_id||null)
        &&summary.confirmation_readback===confirmation.readback
        &&summary.confirmation_delivery_state===deliveryState
        &&summary.billing_id===(billing?.id||null)
        &&(!billing||summary.billing_state===billing.state&&summary.currency===billing.currency
          &&Number(summary.paid_minor)===ledger.total&&Number(summary.balance_minor)===ledger.balance
          &&summary.due_date===billing.due_date&&summary.customer_planned_payment_on===billing.customer_planned_payment_on)){
        return {...detail,summary};
      }
    }
    throw Error('service_unavailable');
  }

  async function snapshot(caseId) {
    uuid(caseId);
    const inquiry = await mail.getInquiry(caseId, fetchImpl);
    const [state, estimates, documents, confirmation, outbox, billings, payments, adjustments, changeOrders, deliveryEvidence, importCorrections, gmailMessages, portal, primaryThread, productionE2e] = await Promise.all([
      one('pa_case_commercial_state', { inquiry_id: 'eq.' + caseId, select: '*' }),
      caseHistory('pa_estimate_revisions',caseId,'issued_at'),
      rows('pa_commercial_documents', { inquiry_id: 'eq.' + caseId, select: 'id,inquiry_id,document_kind,source_kind,gmail_message_id,gmail_attachment_id,original_filename,mime_type,sha256,metadata,created_at', order: 'created_at.desc', limit: '200' }),
      confirmationHistory(caseId),
      caseHistory('pa_commercial_outbox',caseId,'created_at'),
      caseHistory('pa_billings',caseId,'billing_number'),
      caseHistory('pa_payment_records',caseId,'confirmed_at'),
      caseHistory('pa_payment_adjustments',caseId,'adjusted_at'),
      rows('pa_change_orders', { inquiry_id: 'eq.' + caseId, select: '*', order: 'created_at.desc', limit: '100' }),
      caseHistory('pa_estimate_delivery_evidence',caseId,'recorded_at'),
      rows('pa_estimate_import_corrections', { inquiry_id: 'eq.' + caseId, select: '*', order: 'recorded_at.desc', limit: '200' }),
      rows('pa_gmail_message_index', { inquiry_id: 'eq.' + caseId, select: 'gmail_message_id,gmail_thread_id,direction,sent_at,received_at,indexed_at,attachment_metadata', order: 'indexed_at.desc', limit: '200' }),
      one('pa_portals', { case_id: 'eq.' + caseId, select: 'id' }),
      one('pa_gmail_thread_links', { inquiry_id: 'eq.' + caseId, conversation_role: 'eq.primary_conversation', select: 'gmail_thread_id' }),
      emailAddress(inquiry.email) === 'tonokun@gmail.com' ? productionE2eMetadata(caseId) : Promise.resolve(null)
    ]);
    const portalCards = portal ? await rows('pa_portal_document_cards', { portal_id: 'eq.' + portal.id, archived_at: 'is.null', select: 'id,category,title,owner_kind,sort_order,current_version_id,archived_at' }) : [];
    const cardIds = new Set(portalCards.map((item) => item.id));
    const [casePortalVersions, portalPhotos] = portal ? await Promise.all([
      cardIds.size ? rows('pa_portal_document_versions', { card_id: `in.(${[...cardIds].join(',')})`, archived_at: 'is.null', select: 'id,card_id,source_type,source_ref,display_filename,mime_type,version_label,contributor_kind,source_created_at,created_at,archived_at,canonical_attachment_key' }) : [],
      rows('pa_portal_photo_items', { portal_id: 'eq.' + portal.id, archived_at: 'is.null', select: 'id,portal_id,source_type,source_ref,display_filename,mime_type,caption,contributor_kind,owner_kind,source_created_at,sort_order,created_at,archived_at,canonical_attachment_key' })
    ]) : [[], []];
    const effectiveState = state || { inquiry_id: caseId, revision: 0, estimate_change_state: 'ready', fulfillment_state: 'not_confirmed', settlement_state: 'unsettled', unresolved_changes: false };
    // PAUI-133 excludes the new PAUI-132 financial candidate tables. Existing
    // payment and correction evidence remains available above, unchanged.
    const billingAdjustments = [], refunds = [], cancellationSettlement = null;
    const {offers,readback}=confirmation;
    const safeOutbox = outbox.map(({ body_text: _bodyText, secret_envelope: _secretEnvelope, ...item }) => item);
    let terms=null;
    try{if(inquiry.event_date)terms=issuanceTermsV4(inquiry.event_date);}
    catch(error){if(error.message!=='payment_calendar_unavailable')throw error;}
    return {
      case_status: inquiry.status,
      state: effectiveState,
      estimates: estimates.map((estimate) => ({ ...estimate, delivery: estimateDelivery(estimate, safeOutbox, offers, deliveryEvidence, gmailMessages) })),
      documents, offers, confirmation_readback:readback,
      outbox: safeOutbox, billings, billing_adjustments:billingAdjustments, refunds, cancellation_settlement:cancellationSettlement, payments: payments.map((item) => ({ ...item, amount_minor: Number(item.amount) })), adjustments, change_orders: changeOrders,
      estimate_delivery_evidence: deliveryEvidence, estimate_import_corrections: importCorrections,
      confirmation_preflight: {
        event_name: inquiry.event_name, event_date: inquiry.event_date, event_time: inquiry.event_time || null,
        venue: inquiry.venue || null, service_scope: inquiry.request_summary || null,
        organization: inquiry.organization_name || null, contact_name: inquiry.contact_name || inquiry.customer_name || null,
        recipient: inquiry.email, gmail_thread_id: primaryThread?.gmail_thread_id || null,
        delivery_outcome_unresolved: outbox.some(job => deliveryConflicts(job, {
          estimateId: effectiveState.current_estimate_revision_id, offers
        })),
        payment_due_date: terms?.payment_due_date||null,
        cancellation_terms: terms?.cancellation_terms||null
      },
      production_e2e_test: productionE2e ? { state: productionE2e.state, allowed_recipient: productionE2e.allowed_recipient } : null,
      related_materials: buildRelatedMaterials({ caseId, state: effectiveState, estimates, documents, gmailMessages, portalCards, portalVersions: casePortalVersions, portalPhotos })
    };
  }

  async function document(caseId, documentId) {
    await mail.getInquiry(uuid(caseId), fetchImpl);
    const item = await one('pa_commercial_documents', {
      id: 'eq.' + uuid(documentId), inquiry_id: 'eq.' + caseId,
      select: 'original_filename,mime_type,content,sha256'
    });
    if (!item) throw Error('document_identity_mismatch');
    const bytes = fromBytea(item.content);
    if (pdf.sha(bytes) !== item.sha256) throw Error('document_identity_mismatch');
    return { bytes, filename: item.original_filename, mime_type: item.mime_type };
  }

  async function paymentBasisSnapshot(caseId) {
    caseId=uuid(caseId);await mail.getInquiry(caseId,fetchImpl);
    const [basis,events,invoices,invoiceDates]=await Promise.all([one('paui133_payment_basis',{inquiry_id:'eq.'+caseId,select:'*'}),caseHistory('paui133_payment_basis_events',caseId,'created_at'),caseHistory('paui133_invoice_revisions',caseId,'created_at'),caseHistory('paui134_invoice_date_events',caseId,'created_at')]);
    if(basis && (basis.inquiry_id!==caseId || !events.some(event=>Number(event.revision)===Number(basis.revision))))throw Error('service_unavailable');
    if(invoiceDates.some(event=>!invoices.some(invoice=>invoice.id===event.invoice_id)||!Number.isSafeInteger(Number(event.revision))||Number(event.revision)<1))throw Error('service_unavailable');
    return {basis,events,invoices,invoiceDates};
  }

  async function registerInvoiceBasis(input,actor){
    const bytes=Buffer.from(text(input.content_base64,8000000),'base64');
    await pdf.validatePdf(bytes,text(input.sha256,64));
    const attachment=pdfAttachment(input.filename,bytes);
    if(bytes.length>1500000)throw Error('invalid_billing');
    return rpc('paui133_register_invoice',{p_actor:actor.id,p_case:uuid(input.case_id),p_expected_revision:integer(input.expected_revision),
      p_operation:uuid(input.operation_id),p_invoice:uuid(input.invoice_id),p_document:uuid(input.document_id),
      p_filename:attachment.filename,p_content_base64:bytes.toString('base64'),p_sha256:pdf.sha(bytes),p_amount_minor:integer(input.amount_minor,1),
      p_activate:input.activate===true,p_carry_confirmation:input.carry_confirmation===true});
  }


  async function draftCustomerSnapshot(inquiry,estimate,documentRow,quoteBytes,agreement,mode,replaceOfferId=null,issuedDraft=false) {
    let rentalPeriod=null;
    try{rentalPeriod=estimateAmount.estimateRentalPeriod(await estimateAmount.pdfTextLines(quoteBytes));}
    catch{/* The verified estimate remains the source when PDF text is unavailable. */}
    const quoteScope={source:'bound_estimate',sha256:documentRow.sha256,rental_period:rentalPeriod};
    const contactName = String(inquiry.contact_name || inquiry.customer_name || '').trim();
    const organization = String(inquiry.organization_name || '').trim();
    const customerDisplay = [organization, contactName].filter(Boolean).join(' ');
    return {
      snapshot_schema_version: FORMAL_SNAPSHOT_VERSION,
      presentation_version: 5,
      preview_mode: 'pre_issue',
      confirmation_mode: mode,
      case: {
        event_name: String(inquiry.event_name || '').trim(), event_date: String(inquiry.event_date || ''),
        event_time: String(inquiry.event_time || '').trim() || null, venue: String(inquiry.venue || '').trim(),
        service_scope: String(inquiry.request_summary || '').trim(),
        ...(!issuedDraft&&{requested_services:Array.isArray(inquiry.requested_services)
          ? inquiry.requested_services.map(item=>String(item||'').trim()).filter(Boolean) : []})
      },
      customer: { organization: organization || null, department: null, contact_name: contactName, display_name: customerDisplay },
      estimate: {
        estimate_id: estimate.id, revision_number: Number(estimate.revision_number), amount_minor: Number(estimate.amount_minor),
        currency: estimate.currency, original_filename: documentRow.original_filename, document_id: documentRow.id,
        mime_type: documentRow.mime_type, sha256: documentRow.sha256,
        sent_at: estimate.delivery?.state === 'sent' ? estimate.delivery.sent_at || estimate.delivery.finished_at || null : null
      },
      terms: agreement,
      issuance: { issued_at: null, expires_at: null },
      acceptance: { confirmer_name: '', confirmed_at: null, agreed: false },
      customer_acknowledgement: {
        ...(agreement.contract_type && {receipt_layout_version:pdf.RECEIPT_LAYOUT_VERSION}),
        estimate_revision_id: estimate.id, amount_minor: Number(estimate.amount_minor),
        source: replaceOfferId ? 'owner_confirmation_replacement_preview' : 'owner_pre_issue_preview',
        quote_scope: quoteScope,
        ...(replaceOfferId ? { replaced_offer_id: replaceOfferId } : {})
      },
      conditions: estimate.conditions_snapshot || {},
      event_name: String(inquiry.event_name || '').trim(), event_date: String(inquiry.event_date || ''),
      recipient: String(inquiry.email || '').trim(), customer_name: customerDisplay, confirmer_name: contactName,
      amount: Number(estimate.amount_minor), amount_minor: Number(estimate.amount_minor), currency: estimate.currency,
      estimate_revision_id: estimate.id, estimate_revision_number: Number(estimate.revision_number), estimate_sha256: documentRow.sha256,
      order_scope: { performance_time: String(inquiry.event_time || '').trim(), venue: String(inquiry.venue || '').trim(), services: String(inquiry.request_summary || '').trim() },
      request_summary: String(inquiry.request_summary || '').trim(), payment_due_date: agreement.payment_due_date,
      payment_summary: agreement.payment_summary, payment_terms: agreement.payment_terms,
      cancellation_terms: agreement.cancellation_terms, cancellation_bands: agreement.cancellation_bands,
      business_terms: agreement.business_terms, other_terms_sections: agreement.other_terms_sections,
      terms_text: agreement.terms_text, quote: { filename: documentRow.original_filename, mime_type: documentRow.mime_type, sha256: documentRow.sha256, size: quoteBytes.length },
      related_documents: []
    };
  }
  // Draft rendering is read-only and cannot authorize issue or dispatch. The
  // selected quote is loaded by case/revision, never accepted from the client.
  async function profiledAgreement(input, inquiry, estimate, original) {
    const type=input.contract_type;
    const approved=estimate.conditions_snapshot?.payment_approval;
    if(type==='PA_EVENT'){
      const start=text(inquiry.event_date,10);
      const dates={start,end:estimate.conditions_snapshot?.event_end_date||start};
      return confirmationTerms(type,dates,approved);
    }
    if(type!=='EQUIPMENT_RENTAL')throw Error('contract_type_required');
    const digest=pdf.sha(original.bytes);
    const quoteBinding={case_id:inquiry.id,estimate_id:estimate.id,sha256:digest};
    let lines;
    try{lines=await estimateAmount.pdfTextLines(original.bytes);}catch{throw Error('rental_dates_unreadable');}
    const saved=estimate.conditions_snapshot?.rental_dates;
    const isBound=saved&&saved.case_id===inquiry.id&&saved.estimate_id===estimate.id&&saved.sha256===digest;
    const quote=estimateAmount.estimateRentalDates(lines);
    const eventDate=String(inquiry.event_date||'');
    const derived=!isBound&&estimateAmount.deriveRentalDatesFromEvent(quote,eventDate);
    if(derived){
      const {start,end}=quote;
      return {...confirmationTerms(type,derived,approved),rental_dates:{...quoteBinding,...derived,
        source:'event_date_derived',event_date:eventDate,method_version:1,
        quote_start:{month:start.month,day:start.day},quote_end:{month:end.month,day:end.day}}};
    }
    const years=isBound?{start:String(saved.start).slice(0,4),end:String(saved.end).slice(0,4)}
      :{start:input.rental_start_year||null,end:input.rental_end_year||null};
    if(!isBound&&quote.status==='year_required'&&(years.start||years.end)&&input.rental_quote_sha256!==digest)throw Error('stale_confirmation_preview');
    const dates=estimateAmount.estimateRentalDates(lines,years);
    if(dates.status==='year_required')return {rental_year_required:{start:dates.start,end:dates.end,estimate_id:estimate.id,sha256:digest,
      reason:quote.start.year!==null||quote.end.year!==null?'partial_year':'event_date_unresolved'}};
    if(dates.status!=='ready')throw Error(['year_mismatch','date_order_invalid'].includes(dates.status)?'rental_dates_mismatch':'rental_dates_unreadable');
    if(isBound&&(saved.start!==dates.start||saved.end!==dates.end))throw Error('rental_dates_mismatch');
    return {...confirmationTerms(type,dates,approved),rental_dates:{...quoteBinding,start:dates.start,end:dates.end,
      source:quote.status==='ready'?'quote':isBound?'confirmed_estimate':'operator_confirmed',
      ...(isBound&&{confirmed_by:saved.confirmed_by||null,confirmed_at:saved.confirmed_at||null})}};
  }

  async function readConfirmationDraft(input, purpose='confirmation') {
    const caseId = uuid(input.case_id);
    const [current, inquiry] = await Promise.all([snapshot(caseId), mail.getInquiry(caseId, fetchImpl)]);
    const profiled=purpose==='confirmation'&&(input.profiled===true||input.contract_type!=null);
    if(!allowsOrderConfirmation(inquiry))throw Error('pa_only_operation');
    if(!profiled&&purpose==='confirmation')requirePaCase(inquiry);
    if(purpose==='confirmation'&&([inquiry.event_name,inquiry.event_date,inquiry.venue,inquiry.request_summary].some(value=>!String(value||'').trim())
      ||![inquiry.contact_name,inquiry.customer_name].some(value=>String(value||'').trim())))
      throw Error('case_details_incomplete');
    if (current.confirmation_readback !== 'complete') throw Error('confirmation_read_unavailable');
    if (current.state.estimate_change_state !== 'ready') throw Error('commercial_state_changed');
    if (current.offers.some(item => item.state === 'accepted')) throw Error('contract_already_accepted');
    if (current.offers.some(item => item.state === 'active')) throw Error('confirmation_already_active');
    const estimate = current.estimates.find(item => item.id === current.state.current_estimate_revision_id);
    if (!estimate) throw Error('estimate_not_found');
    if (current.confirmation_preflight.delivery_outcome_unresolved) throw Error('delivery_outcome_unresolved');
    const original = await document(caseId, estimate.document_id);
    if (original.mime_type !== 'application/pdf') throw Error('document_identity_mismatch');
    await pdf.validatePdf(original.bytes, pdf.sha(original.bytes));
    const agreement = profiled?await profiledAgreement(input,inquiry,estimate,original):purpose==='confirmation'?termsForIssue(text(inquiry.event_date,10)):null;
    if(agreement?.rental_year_required)return {pendingRentalYear:agreement.rental_year_required};
    const customerSnapshot = agreement ? await draftCustomerSnapshot(inquiry,estimate,{
      id:estimate.document_id,original_filename:original.filename,mime_type:original.mime_type,sha256:pdf.sha(original.bytes)
    },original.bytes,agreement,DIRECT_CONFIRM_WITH_ESTIMATE,null,true) : null;
    const notes=specialNotes(input);
    if(notes&&!profiled)throw Error('invalid_special_notes');
    if(notes)customerSnapshot.customer_acknowledgement.special_notes=notes;
    const documentFingerprint = customerSnapshot ? pdf.sha(Buffer.from(canonical({
      snapshot:customerSnapshot, case_revision:inquiry.updated_at||null, state_revision:Number(current.state.revision),
      receipt_template:customerSnapshot.customer_acknowledgement.receipt_layout_version ?? pdf.RECEIPT_V41_TEMPLATE_SHA,
      customer_template:CUSTOMER_CONFIRMATION_TEMPLATE_VERSION
    }),'utf8')) : null;
    return {caseId,current,inquiry,estimate,original,agreement,customerSnapshot,documentFingerprint};
  }

  async function verifyDraftAmount(draft,confirmed) {
    const amount=await estimateAmount.extractEstimateAmount(draft.original.bytes);
    if(amount.status==='HIGH_CONFIDENCE'){
      if(amount.amount_minor!==Number(draft.estimate.amount_minor))throw Error('amount_extraction_mismatch');
    }else if(confirmed!==true)throw Error('estimate_amount_review_required');
    return amount;
  }
  // Legacy snapshots retain the intake for compatibility, while new customer projections use the bound estimate.
  const customerOrderPreview=snapshot=>({
    ...snapshot,case:{...snapshot.case,service_scope:pdf.BOUND_ESTIMATE_SCOPE,requested_services:undefined},
    order_scope:{...snapshot.order_scope,services:pdf.BOUND_ESTIMATE_SCOPE},request_summary:pdf.BOUND_ESTIMATE_SCOPE
  });
  async function confirmationDraftDocument(input) {
    const draft=await readConfirmationDraft(input);
    if(draft.pendingRentalYear)return {rental_year_required:draft.pendingRentalYear};
    const amount=await estimateAmount.extractEstimateAmount(draft.original.bytes);
    return {fingerprint:draft.documentFingerprint, customer_snapshot:customerOrderPreview(draft.customerSnapshot),
      estimate:draft.customerSnapshot.estimate,amount_extraction:amount,
      ...(draft.agreement.rental_dates&&{rental_period:{start:draft.agreement.rental_dates.start,end:draft.agreement.rental_dates.end}})};
  }
  async function confirmationDraftReceipt(input) {
    const draft=await readConfirmationDraft(input);
    if(draft.pendingRentalYear)throw Error('rental_year_required');
    if(draft.documentFingerprint!==input.document_fingerprint)throw Error('stale_confirmation_preview');
    const file=await createReceipt(draft.customerSnapshot,draft.original.bytes);
    return {bytes:file.bytes,filename:(draft.agreement.confirmation_title||'正式受注確認書')+'_確認用.pdf',mime_type:'application/pdf'};
  }
  async function estimateAmountPreview(input) {
    if(!allowsOrderConfirmation(await mail.getInquiry(uuid(input.case_id),fetchImpl)))throw Error('pa_only_operation');
    const bytes=Buffer.from(text(input.content_base64,2100000),'base64');
    if(bytes.length>1500000)throw Error('invalid_estimate');
    await pdf.validatePdf(bytes,text(input.sha256,64));
    return estimateAmount.extractEstimateAmount(bytes);
  }

  async function confirmationDraftAuthority(input, purpose='confirmation', audit=false) {
    const authority=await readConfirmationDraft(input,purpose);
    if(authority.pendingRentalYear)throw Error('rental_year_required');
    const {caseId,current,inquiry,estimate,original,agreement,customerSnapshot,documentFingerprint}=authority;
    if(input.document_fingerprint!=null&&input.document_fingerprint!==documentFingerprint)throw Error('stale_confirmation_preview');
    if(purpose==='confirmation'&&input.document_fingerprint&&!audit)await verifyDraftAmount(authority,input.amount_confirmed);
    if(audit){
      const title=agreement?.confirmation_title||'正式受注確認';
      input={...input,recipient:'preview@example.invalid',subject:orderSubject(inquiry.event_name),
        body:'お世話になっております。\n\nどうぞよろしくお願いいたします。',attachments:[]};
    }
    const draft = prepareCommercialDraft({ purpose, contractType:agreement?.contract_type, caseId, estimateId: estimate.id, documentId: estimate.document_id,
      estimateSha256: pdf.sha(original.bytes), recipient: input.recipient, subject: input.subject, body: input.body,
      quote: { filename: original.filename, mime_type: original.mime_type, data: original.bytes.toString('base64url') },
      additionalAttachments: input.attachments });
    const body = mail.normalizeCustomerBody(purpose==='confirmation'?draft.bodyTemplate.replace('{{CONFIRMATION_URL}}', CONFIRMATION_URL_PLACEHOLDER):draft.bodyTemplate);
    const estimateDeliveryIds=purpose==='estimate'?current.outbox.filter(job=>job.job_kind==='estimate'&&job.aggregate_id===estimate.id).map(job=>job.id).sort():null;
    const formalOfferIds=purpose==='confirmation'?current.offers.map(offer=>offer.id).sort():null;
    const binding = { draft: draft.fingerprint, case_revision: inquiry.updated_at || null,
      state_revision: Number(current.state.revision), estimate_revision_number: Number(estimate.revision_number),
      estimate_amount_minor: Number(estimate.amount_minor), conditions: estimate.conditions_snapshot || {},
      ...(purpose==='estimate'?{estimate_delivery_ids:estimateDeliveryIds}:{formal_offer_ids:formalOfferIds}),terms: agreement, rendered_body: body,
      ...(customerSnapshot&&{quote_scope:customerSnapshot.customer_acknowledgement.quote_scope}),
      ...(customerSnapshot?.customer_acknowledgement.special_notes && {special_notes:customerSnapshot.customer_acknowledgement.special_notes}),
      ...(agreement?.contract_type && {receipt_layout_version:customerSnapshot.customer_acknowledgement.receipt_layout_version}),
      ...(input.document_fingerprint && {document_fingerprint:documentFingerprint,amount_confirmed:input.amount_confirmed===true}) };
    const preview = { preview_kind: 'draft_read_only', send_authorized: false,
      fingerprint: pdf.sha(Buffer.from(canonical(binding), 'utf8')), recipient: draft.recipient,
      subject: draft.subject, body, html: mail.buildCustomerHtml(body), attachments: draft.manifest,
      ...(customerSnapshot&&{customer_snapshot:customerOrderPreview(customerSnapshot),document_fingerprint:documentFingerprint}),
      estimate: { id: estimate.id, document_id: estimate.document_id, revision_number: Number(estimate.revision_number),
        amount_minor: Number(estimate.amount_minor), original_filename:original.filename,sha256: draft.manifest[0].sha256 },
      terms:agreement?{cancellation_terms:agreement.cancellation_terms,payment_terms:agreement.payment_terms,payment_due_date:agreement.payment_due_date}:null };
    return { preview, current, inquiry, estimate, original, draft, agreement, customerSnapshot, estimateDeliveryIds, formalOfferIds };
  }
  async function confirmationDraftPreview(input) { return (await confirmationDraftAuthority(input)).preview; }
  async function confirmationDraftAuditPreview(input) {
    const {preview}=await confirmationDraftAuthority(input,'confirmation',true);
    const {fingerprint: _sendFingerprint,...projection}=preview;
    return projection;
  }
  async function estimateDraftPreview(input) { return (await confirmationDraftAuthority(input,'estimate')).preview; }

  async function invoiceDraftAuthority(input){
    const caseId=uuid(input.case_id),invoiceId=uuid(input.invoice_id);
    const [payment,inquiry,invoice,outbox]=await Promise.all([paymentBasisSnapshot(caseId),mail.getInquiry(caseId,fetchImpl),
      one('paui133_invoice_revisions',{id:'eq.'+invoiceId,inquiry_id:'eq.'+caseId,select:'*'}),caseHistory('pa_commercial_outbox',caseId,'created_at')]);
    requirePaCase(inquiry);
    if(!invoice||['closed','declined','schedule_unavailable','on_hold'].includes(inquiry.status)||inquiry.deleted_at)throw Error('case_unavailable');
    const original=await document(caseId,invoice.document_id);await pdf.validatePdf(original.bytes,pdf.sha(original.bytes));
    const draft=prepareCommercialDraft({purpose:'invoice',caseId,estimateId:invoice.id,documentId:invoice.document_id,
      estimateSha256:pdf.sha(original.bytes),recipient:input.recipient,subject:input.subject,body:input.body,
      quote:{filename:original.filename,mime_type:original.mime_type,data:original.bytes.toString('base64url')},additionalAttachments:input.attachments});
    const body=mail.normalizeCustomerBody(draft.bodyTemplate),basisRevision=Number(payment.basis?.revision||0);
    const invoiceDeliveryIds=outbox.filter(job=>job.job_kind==='invoice'&&job.aggregate_id===invoiceId).map(job=>job.id).sort();
    const binding={draft:draft.fingerprint,case_updated_at:inquiry.updated_at||null,case_status:inquiry.status,invoice_delivery_ids:invoiceDeliveryIds,
      basis_revision:basisRevision,invoice_revision:Number(invoice.revision_number),amount_minor:Number(invoice.amount_minor),rendered_body:body};
    return {invoice,draft,basisRevision,invoiceDeliveryIds,preview:{preview_kind:'draft_read_only',send_authorized:false,
      fingerprint:pdf.sha(Buffer.from(canonical(binding),'utf8')),recipient:draft.recipient,subject:draft.subject,body,
      attachments:draft.manifest,estimate:{id:invoice.id,document_id:invoice.document_id,revision_number:Number(invoice.revision_number),
        amount_minor:Number(invoice.amount_minor),original_filename:original.filename,sha256:draft.manifest[0].sha256},terms:null}};
  }
  async function invoiceDraftPreview(input){return (await invoiceDraftAuthority(input)).preview;}
  async function queueInvoiceDraftAndSend(input,actor){
    const caseId=uuid(input.case_id),operationId=uuid(input.operation_id),invoiceId=uuid(input.invoice_id);
    const previous=await one('pa_commercial_outbox',{operation_id:'eq.'+operationId,select:'*'});
    if(previous){
      if(previous.inquiry_id!==caseId||previous.job_kind!=='invoice'||previous.aggregate_id!==invoiceId||previous.reply_binding?.purpose!=='invoice'
       ||previous.reply_binding?.actor_id!==actor.id||previous.reply_binding?.preview_fingerprint!==input.preview_fingerprint)throw Error('idempotency_payload_mismatch');
      const invoice=await one('paui133_invoice_revisions',{id:'eq.'+invoiceId,inquiry_id:'eq.'+caseId,select:'*'});
      if(!invoice)throw Error('document_identity_mismatch');const original=await document(caseId,invoice.document_id);
      const draft=prepareCommercialDraft({purpose:'invoice',caseId,estimateId:invoice.id,documentId:invoice.document_id,
       estimateSha256:pdf.sha(original.bytes),recipient:input.recipient,subject:input.subject,body:input.body,
       quote:{filename:original.filename,mime_type:original.mime_type,data:original.bytes.toString('base64url')},additionalAttachments:input.attachments});
      if(draft.fingerprint!==previous.reply_binding.paui132_draft_fingerprint)throw Error('idempotency_payload_mismatch');
      return {outbox_id:previous.id,state:previous.state,provider_message_id:previous.provider_message_id||null,already_committed:true,
        ...(previous.state==='sent'?await projectSentConfirmation(previous,actor):{})};
    }
    const prepared=await invoiceDraftAuthority(input);
    if(prepared.preview.fingerprint!==text(input.preview_fingerprint,64))throw Error('stale_confirmation_preview');
    const {draft,basisRevision,invoice,invoiceDeliveryIds}=prepared,manifest=draft.manifest.slice(1).map(({role,...file})=>file);
    const files=draft.attachments.slice(1).map((file,index)=>({...manifest[index],data:Buffer.from(file.data,'base64url').toString('base64')}));
    const queued=await rpc('paui133_queue_invoice_mail',{p_actor:actor.id,p_case:caseId,p_invoice:invoice.id,p_expected_basis_revision:basisRevision,
      p_operation:operationId,p_recipient:draft.recipient,p_subject:draft.subject,p_body:prepared.preview.body,
      p_binding:{delivery_mode:'new_message',purpose:'invoice',actor_id:actor.id,basis_revision:basisRevision,preview_fingerprint:prepared.preview.fingerprint,
        paui132_draft_fingerprint:draft.fingerprint,invoice_delivery_ids:invoiceDeliveryIds,paui132_reference_attachments:manifest},p_files:files});
    if(queued.already_committed)return {...queued};
    const result=await dispatch({case_id:caseId,job_id:queued.outbox_id},actor);return {outbox_id:queued.outbox_id,...result};
  }

  async function queueEstimateDraftAndSend(input,actor) {
    const caseId=uuid(input.case_id),operationId=uuid(input.operation_id);
    const previous=await one('pa_commercial_outbox',{operation_id:'eq.'+operationId,select:'*'});
    if(previous){
      if(previous.inquiry_id!==caseId||previous.job_kind!=='estimate'||previous.reply_binding?.purpose!=='estimate'
        ||previous.reply_binding?.actor_id!==actor.id||previous.reply_binding?.preview_fingerprint!==input.preview_fingerprint)throw Error('idempotency_payload_mismatch');
      const estimate=await one('pa_estimate_revisions',{id:'eq.'+previous.aggregate_id,inquiry_id:'eq.'+caseId,select:'*'});
      if(!estimate)throw Error('document_identity_mismatch');
      const original=await document(caseId,estimate.document_id);
      const draft=prepareCommercialDraft({purpose:'estimate',caseId,estimateId:estimate.id,documentId:estimate.document_id,
        estimateSha256:pdf.sha(original.bytes),recipient:input.recipient,subject:input.subject,body:input.body,
        quote:{filename:original.filename,mime_type:original.mime_type,data:original.bytes.toString('base64url')},additionalAttachments:input.attachments});
      if(draft.fingerprint!==previous.reply_binding.paui132_draft_fingerprint)throw Error('idempotency_payload_mismatch');
      return {outbox_id:previous.id,state:previous.state,provider_message_id:previous.provider_message_id||null,already_committed:true,
        ...(previous.state==='sent'?await projectSentConfirmation(previous,actor):{})};
    }
    const prepared=await confirmationDraftAuthority(input,'estimate');
    if(prepared.preview.fingerprint!==text(input.preview_fingerprint,64))throw Error('stale_confirmation_preview');
    const {draft,current,estimate,estimateDeliveryIds}=prepared;
    const manifest=draft.manifest.slice(1).map(({role,...file})=>file);
    const files=draft.attachments.slice(1).map((file,index)=>({...manifest[index],data:Buffer.from(file.data,'base64url').toString('base64')}));
    const queued=await rpc('paui132_queue_estimate_mail',{p_actor:actor.id,p_case:caseId,p_estimate:estimate.id,p_expected_revision:current.state.revision,
      p_operation:operationId,p_recipient:draft.recipient,p_subject:draft.subject,p_body:prepared.preview.body,
      p_binding:{delivery_mode:'new_message',purpose:'estimate',actor_id:actor.id,preview_fingerprint:prepared.preview.fingerprint,
        paui132_draft_fingerprint:draft.fingerprint,estimate_delivery_ids:estimateDeliveryIds,paui132_reference_attachments:manifest},p_files:files});
    if(queued.already_committed)return {...queued};
    const result=await dispatch({case_id:caseId,job_id:queued.outbox_id},actor);
    return {outbox_id:queued.outbox_id,...result};
  }

  // The issue endpoint creates a queued confirmation only; it never dispatches.
  async function issueDraftConfirmation(input, actor) {
    requireContractOperations();
    const caseId = uuid(input.case_id), operationId = uuid(input.operation_id);
    const priorJob = await one('pa_commercial_outbox', { operation_id: 'eq.' + operationId, select: '*' });
    if (priorJob) {
      const offer = await one('pa_contract_offers', { id: 'eq.' + priorJob.aggregate_id, select: '*' });
      if (!offer || priorJob.inquiry_id !== caseId || priorJob.job_kind !== 'confirmation'
        || priorJob.reply_binding?.delivery_mode !== 'new_message'
        || offer.snapshot?.customer_acknowledgement?.preview_fingerprint !== input.preview_fingerprint) throw Error('idempotency_payload_mismatch');
      const original = await document(caseId, offer.snapshot.estimate.document_id);
      const originalType=offer.snapshot?.terms?.contract_type;
      if((offer.snapshot.customer_acknowledgement.special_notes||'')!==specialNotes(input))throw Error('idempotency_payload_mismatch');
      if(originalType&&input.contract_type!==originalType)throw Error('idempotency_payload_mismatch');
      const candidate = prepareConfirmationDraft({ originalFormat:!String(priorJob.body_text||'').includes('正式発注のお手続きはこちら：{{CONFIRMATION_URL}}'), caseId, contractType:originalType, estimateId: offer.estimate_revision_id,
        documentId: offer.snapshot.estimate.document_id, estimateSha256: offer.quote_sha256,
        recipient: input.recipient, subject: input.subject, body: input.body,
        quote: {filename:original.filename,mime_type:original.mime_type,data:original.bytes.toString('base64url')},
        additionalAttachments: input.attachments });
      if (candidate.fingerprint !== priorJob.reply_binding.paui132_draft_fingerprint) throw Error('idempotency_payload_mismatch');
      return {id:offer.id,version:offer.version,outbox_id:priorJob.id,already_committed:true,secret_url_returned_once:null};
    }
    const prepared = await confirmationDraftAuthority(input);
    if (prepared.preview.fingerprint !== text(input.preview_fingerprint, 64)) throw Error('stale_confirmation_preview');
    const { current, inquiry, estimate, original, draft, agreement, formalOfferIds } = prepared;
    const token = crypto.randomBytes(32).toString('hex');
    const origin = String(process.env.PA_PUBLIC_ORIGIN || 'https://ara-tech.cc').replace(/\/+$/u, '');
    const confirmationUrl = origin + '/pa-contract.html#' + token;
    const manifest = draft.manifest.slice(1).map(({role, ...file}) => file);
    const files = draft.attachments.slice(1).map((file, index) => ({ ...manifest[index], data: Buffer.from(file.data, 'base64url').toString('base64') }));
    const profiled=Boolean(agreement.contract_type);
    const rentalDates=agreement.rental_dates;
    const issuanceTerms=rentalDates?.source==='operator_confirmed'
      ? {...agreement,rental_dates:{...rentalDates,confirmed_by:actor.id,confirmed_at:new Date().toISOString()}}
      : agreement;
    const result = await rpc(profiled?'paui164_issue_confirmation':'paui132_issue_confirmation', {
      p_actor:actor.id,p_case:caseId,p_expected_revision:current.state.revision,p_estimate:estimate.id,
      p_offer:crypto.randomUUID(),p_operation:operationId,p_token_hash:pdf.sha(token),p_secret_envelope:encryptSecret(confirmationUrl),
      p_snapshot:{snapshot_schema_version:FORMAL_SNAPSHOT_VERSION,confirmation_mode:DIRECT_CONFIRM_WITH_ESTIMATE,
        preview_binding:{case_updated_at:inquiry.updated_at,...(profiled&&{case_type:inquiry.case_type}),estimate_id:estimate.id,revision_number:Number(estimate.revision_number),
          amount_minor:Number(estimate.amount_minor),document_id:estimate.document_id,filename:original.filename,sha256:draft.manifest[0].sha256},
        customer_acknowledgement:{estimate_revision_id:estimate.id,amount_minor:Number(estimate.amount_minor),source:'owner_pre_issue_preview',preview_fingerprint:prepared.preview.fingerprint,
          ...(prepared.customerSnapshot.customer_acknowledgement.special_notes && {special_notes:prepared.customerSnapshot.customer_acknowledgement.special_notes}),
          ...(profiled && {receipt_layout_version:prepared.customerSnapshot.customer_acknowledgement.receipt_layout_version}),
          quote_scope:prepared.preview.customer_snapshot.customer_acknowledgement.quote_scope},
        conditions:estimate.conditions_snapshot,...issuanceTerms},
      p_recipient:draft.recipient,p_subject:draft.subject,p_body:draft.bodyTemplate,
      p_reply_binding:{confirmation_mode:DIRECT_CONFIRM_WITH_ESTIMATE,delivery_mode:'new_message',thread_id:null,
        paui132_draft_fingerprint:draft.fingerprint,formal_offer_ids:formalOfferIds,paui132_reference_attachments:manifest,
        ...(profiled&&{order_contract_type:agreement.contract_type,order_terms_sha256:agreement.terms_sha256})},p_files:files
    });
    return {...result,secret_url_returned_once:result.already_committed ? null : confirmationUrl};
  }

  async function issueDraftConfirmationAndSend(input, actor) {
    const prior = await one('pa_commercial_outbox',{operation_id:'eq.'+uuid(input.operation_id),select:'id'});
    // A repeated operation is only read back; it is never a new send attempt.
    if (prior) {
      const result = await issueDraftConfirmation(input,actor);
      const job = await one('pa_commercial_outbox',{id:'eq.'+result.outbox_id,select:'*'});
      return {id:result.id,outbox_id:result.outbox_id,state:job?.state || 'unknown',provider_message_id:job?.provider_message_id || null,already_committed:true,
        ...(job?.state==='sent'?await projectSentConfirmation(job,actor):{})};
    }
    const reviewed = await confirmationDraftAuthority(input);
    if (reviewed.preview.fingerprint !== text(input.preview_fingerprint,64)) throw Error('stale_confirmation_preview');
    const issued = await issueDraftConfirmation(input,actor);
    if (issued.already_committed) {
      const job = await one('pa_commercial_outbox',{id:'eq.'+issued.outbox_id,select:'*'});
      return {id:issued.id,outbox_id:issued.outbox_id,state:job?.state || 'unknown',provider_message_id:job?.provider_message_id || null,already_committed:true,
        ...(job?.state==='sent'?await projectSentConfirmation(job,actor):{})};
    }
    const ready = await issuedConfirmationAuthority({case_id:input.case_id,offer_id:issued.id},actor);
    const reviewedDocument = reviewed.customerSnapshot;
    const issuedDocument = ready.offer.snapshot;
    const documentFields = ['case','customer','estimate','quote','conditions','related_documents'];
    const differs = issuedDocument.customer_acknowledgement?.special_notes !== reviewedDocument.customer_acknowledgement?.special_notes ||
      issuedDocument.customer_acknowledgement?.receipt_layout_version !== reviewedDocument.customer_acknowledgement?.receipt_layout_version ||
      canonical(issuedDocument.customer_acknowledgement?.quote_scope)!==canonical(reviewedDocument.customer_acknowledgement?.quote_scope) ||
      input.document_fingerprint && (
      documentFields.some(key=>canonical(issuedDocument[key])!==canonical(reviewedDocument[key])) ||
      Object.entries(issuedDocument.terms).some(([key,value])=>{
        const reviewedTerms=reviewedDocument.terms;
        if(reviewedTerms.contract_type&&key==='rental_dates'&&value?.source==='operator_confirmed'){
          const {confirmed_by,confirmed_at,...period}=value;
          return confirmed_by!==actor.id||!Number.isFinite(Date.parse(confirmed_at))||canonical(period)!==canonical(reviewedTerms.rental_dates);
        }
        return canonical(value??null)!==canonical(reviewedTerms[key]??null);
      })
    );
    if (ready.email.recipient !== reviewed.preview.recipient || ready.email.subject !== reviewed.preview.subject
      || ready.email.body !== reviewed.preview.body || canonical(ready.authority.attachments) !== canonical(reviewed.draft.manifest.slice(1).map(({role,...item})=>item))
      || ready.offer.estimate_revision_id !== reviewed.estimate.id || differs) throw Error('stale_confirmation_preview');
    const sent = await dispatch({case_id:input.case_id,offer_id:issued.id,job_id:issued.outbox_id,preview_fingerprint:ready.fingerprint},actor);
    return {id:issued.id,outbox_id:issued.outbox_id,...sent};
  }

  async function mailPreview({ caseId, actor, body, attachments = [], replySource = null, ccAddresses = [] }) {
    return gmail.replyPreview({
      inquiryId: caseId,
      actorId: actor.id,
      body,
      attachments, ccAddresses,
      ...(replySource ? { replySourceMessageId: replySource.message_id, replySourceThreadId: replySource.thread_id } : {})
    }, fetchImpl);
  }
  const pdfAttachment = (filename, bytes) => ({
    filename: text(filename, 500), mime_type: 'application/pdf', data: bytes.toString('base64url')
  });
  const composerPreview = async (input, actor) => {
    const attachments = [];
    if (input.filename !== undefined || input.content_base64 !== undefined || input.sha256 !== undefined) {
      const bytes = Buffer.from(text(input.content_base64, 8000000), 'base64');
      await pdf.validatePdf(bytes, text(input.sha256, 64));
      attachments.push(pdfAttachment(input.filename, bytes));
    }
    return mailPreview({
      caseId: uuid(input.case_id), actor, body: text(input.body, 20000), attachments,
      ccAddresses: Array.isArray(input.cc_addresses) ? input.cc_addresses : [], replySource: input.reply_source || null
    });
  };
  const verifyComposerPreview = (input, actor, preview, attachment) => {
    if (input.preview_token !== undefined) gmail.verifyReplyPreview({
      confirmationToken: input.preview_token, preview, actorId: actor.id, attachments: [attachment]
    });
  };
  const replyBinding = (preview) => ({
    thread_id: preview.gmail_thread_id,
    confirmation_token: preview.confirmation_token,
    delivery_mode: preview.delivery_mode || 'reply',
    reply_source_explicit: Boolean(preview.reply_source_explicit),
    reply_source_message_id: preview.reply_source_message_id || null,
    reply_source_thread_id: preview.gmail_thread_id,
    cc_addresses: preview.cc_addresses || []
  });

  async function confirmationAuthority(caseId, actor, options = {}) {
    const safeCaseId = uuid(caseId);
    const replaceOfferId = options.replace_offer_id ? uuid(options.replace_offer_id) : null;
    const current = await snapshot(safeCaseId);
    const mode = confirmationMode(replaceOfferId
      ? current.offers.find((offer) => offer.id === replaceOfferId)?.snapshot?.confirmation_mode
      : options.confirmation_mode);
    const estimate = current.estimates.find((item) => item.id === current.state.current_estimate_revision_id);
    if (!estimate) throw Error('estimate_not_found');
    if (current.state.estimate_change_state !== 'ready') throw Error('commercial_state_changed');
    if (current.outbox.some((job) => deliveryConflicts(job, { operationId: options.operation_id,
      estimateId: estimate.id, confirmationId: replaceOfferId, offers: current.offers }))) throw Error('delivery_outcome_unresolved');
    if (current.offers.some((item) => item.state === 'accepted')) throw Error('contract_already_accepted');
    const activeOffers = current.offers.filter((item) => item.state === 'active');
    if (replaceOfferId) {
      if (activeOffers.length !== 1 || activeOffers[0].id !== replaceOfferId
        || activeOffers[0].estimate_revision_id !== estimate.id) throw Error('replacement_target_changed');
      const deliveryInProgress = current.outbox.some((item) => item.aggregate_id === replaceOfferId
        && ['confirmation', 'confirmation_reminder'].includes(item.job_kind)
        && item.state === 'processing' && Number(new Date(item.lease_expires_at)) > Date.now());
      if (deliveryInProgress) {
        throw Error('confirmation_delivery_in_progress');
      }
    } else if (activeOffers.length) throw Error('confirmation_already_active');
    const [inquiry, documentRow] = await Promise.all([
      mail.getInquiry(safeCaseId, fetchImpl),
      one('pa_commercial_documents', {
        id: 'eq.' + estimate.document_id, inquiry_id: 'eq.' + safeCaseId,
        select: 'id,original_filename,mime_type,content,sha256,created_at'
      })
    ]);
    if (!documentRow) throw Error('document_identity_mismatch');
    const quoteBytes = fromBytea(documentRow.content);
    if (documentRow.mime_type !== 'application/pdf' || pdf.sha(quoteBytes) !== documentRow.sha256) throw Error('document_identity_mismatch');
    await pdf.validatePdf(quoteBytes, documentRow.sha256);
    const agreement = termsForIssue(text(inquiry.event_date, 10));
    const contact = String(inquiry.contact_name || inquiry.customer_name || 'ご担当者').trim().replace(/\s*様\s*$/u, '');
    const bodyTemplate = orderNotice(contact+' 様\n\nお世話になっております。\n「'+String(inquiry.event_name||'').trim()+'」のお見積書をお送りします。\n\nどうぞよろしくお願いいたします。');
    const previewBody = bodyTemplate.replace('{{CONFIRMATION_URL}}', CONFIRMATION_URL_PLACEHOLDER);
    const confirmationAttachment = [{ filename: documentRow.original_filename, mime_type: documentRow.mime_type, data: quoteBytes.toString('base64url') }];
    const email = await confirmationMailPreview({ caseId: safeCaseId, actor, body: previewBody, attachments: confirmationAttachment, contentOnly: true });
    if (emailAddress(email.recipient) !== emailAddress(inquiry.email)) throw Error('invalid_contract');
    if (mode === DIRECT_CONFIRM_WITH_ESTIMATE && email.gmail_thread_id !== current.confirmation_preflight.gmail_thread_id) throw Error('invalid_contract');
    const customerSnapshot = await draftCustomerSnapshot(inquiry,estimate,documentRow,quoteBytes,agreement,mode,replaceOfferId);
    const authority = {
      preview_version: PRE_ISSUE_PREVIEW_VERSION,
      confirmation_mode: mode,
      case_id: safeCaseId,
      case_revision: inquiry.updated_at || null,
      commercial_state_revision: Number(current.state.revision),
      event: customerSnapshot.case,
      customer: customerSnapshot.customer,
      inquiry_recipient_email: String(inquiry.email || '').trim(),
      recipient_email: email.recipient,
      recipient_thread: email.gmail_thread_id,
      reply_source_message_id: email.reply_source_message_id,
      cc: email.cc_addresses || [],
      current_estimate: customerSnapshot.estimate,
      estimate_conditions: estimate.conditions_snapshot || {},
      terms_version: agreement.terms_version,
      terms_content_sha256: pdf.sha(Buffer.from(canonical(agreement), 'utf8')),
      payment_due_date: agreement.payment_due_date,
      receipt_template_version: RECEIPT_TEMPLATE_VERSION,
      receipt_template_sha256: pdf.RECEIPT_V41_TEMPLATE_SHA,
      customer_confirmation_template_version: CUSTOMER_CONFIRMATION_TEMPLATE_VERSION,
      customer_service_summary: pdf.customerServiceSummary(customerSnapshot.case),
      quote_scope: customerSnapshot.customer_acknowledgement.quote_scope,
      email_subject: email.subject,
      email_body_template: bodyTemplate,
      email_html_sha256: pdf.sha(Buffer.from(email.html, 'utf8')),
      replacement_offer_id: replaceOfferId
    };
    const fingerprint = pdf.sha(Buffer.from(canonical(authority), 'utf8'));
    return { current, inquiry, estimate, documentRow, quoteBytes, confirmationAttachment, agreement, bodyTemplate, email, customerSnapshot, authority, fingerprint };
  }

  async function loadConfirmationReferences(job) {
    const manifest = job.reply_binding?.paui132_reference_attachments;
    if (!Array.isArray(manifest)) throw Error('document_identity_mismatch');
    const stored = await rows('paui132_confirmation_attachments', {outbox_id:'eq.'+job.id,inquiry_id:'eq.'+job.inquiry_id,
      select:'position,filename,mime_type,content,sha256',order:'position.asc'});
    if (!Array.isArray(stored) || stored.length !== manifest.length) throw Error('document_identity_mismatch');
    return stored.map((file, index) => {
      const bytes = fromBytea(file.content), expected = manifest[index];
      if (Number(file.position) !== index || file.filename !== expected?.filename || file.mime_type !== expected?.mime_type
        || file.sha256 !== expected?.sha256 || bytes.length !== Number(expected?.size) || pdf.sha(bytes) !== file.sha256)
        throw Error('document_identity_mismatch');
      return {filename:file.filename,mime_type:file.mime_type,data:bytes.toString('base64url')};
    });
  }

  async function issuedConfirmationAuthority(input, actor) {
    const caseId = uuid(input.case_id);
    const offerId = uuid(input.offer_id);
    const current = await snapshot(caseId);
    const activeOffers = current.offers.filter((item) => item.state === 'active');
    const offerSummary = activeOffers.find((item) => item.id === offerId);
    if (activeOffers.length !== 1 || !offerSummary || current.offers.some((item) => item.state === 'accepted')) throw Error('invalid_contract');
    const [offer, job] = await Promise.all([
      one('pa_contract_offers', { id: 'eq.' + offerId, inquiry_id: 'eq.' + caseId, select: '*' }),
      one('pa_commercial_outbox', { inquiry_id: 'eq.' + caseId, aggregate_id: 'eq.' + offerId, job_kind: 'eq.confirmation', select: '*' })
    ]);
    if (!offer || !job || !['queued', 'failed'].includes(job.state) || !job.secret_envelope || Number(new Date(offer.expires_at)) <= Date.now()) throw Error('invalid_contract');
    if (job.reply_binding?.delivery_mode === 'new_message') {
      const estimate = current.estimates.find(item => item.id === offer.estimate_revision_id);
      const documentRow = estimate && current.documents.find(item => item.id === estimate.document_id);
      if (!estimate || !documentRow || current.state.current_estimate_revision_id !== estimate.id
        || current.state.estimate_change_state !== 'ready' || offer.snapshot?.estimate?.estimate_id !== estimate.id
        || offer.snapshot?.estimate?.document_id !== documentRow.id || offer.snapshot?.estimate?.sha256 !== documentRow.sha256
        || Number(offer.snapshot?.estimate?.revision_number) !== Number(estimate.revision_number)
        || Number(offer.snapshot?.estimate?.amount_minor) !== Number(estimate.amount_minor)
        || offer.snapshot?.recipient !== job.recipient || !Array.isArray(job.attachment_ids)
        || job.attachment_ids.length !== 1 || job.attachment_ids[0] !== documentRow.id
        || pdf.sha(Buffer.from(postgresJsonbText(offer.snapshot), 'utf8')) !== offer.snapshot_sha256) throw Error('document_identity_mismatch');
      const quoteBytes = fromBytea(offer.quote_pdf), original = await document(caseId, documentRow.id);
      if (pdf.sha(quoteBytes) !== offer.quote_sha256 || !original.bytes.equals(quoteBytes)) throw Error('document_identity_mismatch');
      await pdf.validatePdf(quoteBytes, offer.quote_sha256);
      const manifest = job.reply_binding.paui132_reference_attachments;
      const references = await loadConfirmationReferences(job);
      const attachment = mail.normalizeReplyAttachments([{filename:original.filename,mime_type:original.mime_type,data:quoteBytes.toString('base64url')},...references]);
      const bodyTemplate = text(job.body_text, 20000);
      if (bodyTemplate.split('{{CONFIRMATION_URL}}').length !== 2) throw Error('invalid_contract');
      const body = mail.normalizeCustomerBody(bodyTemplate.replace('{{CONFIRMATION_URL}}', CONFIRMATION_URL_PLACEHOLDER));
      const email = {recipient:job.recipient,subject:job.subject,body,html:mail.buildCustomerHtml(body),gmail_thread_id:null,reply_source_message_id:null,cc_addresses:[]};
      const authority = {offer_id:offer.id,offer_version:Number(offer.version),offer_snapshot_sha256:offer.snapshot_sha256,
        outbox_id:job.id,outbox_state:job.state,recipient:job.recipient,subject:job.subject,
        body_template_sha256:pdf.sha(Buffer.from(bodyTemplate,'utf8')),rendered_body_sha256:pdf.sha(Buffer.from(body,'utf8')),
        estimate_sha256:offer.quote_sha256,attachments:manifest,current_estimate_revision_id:current.state.current_estimate_revision_id,
        delivery_mode:'new_message'};
      return {current,offer,job,estimate,documentRow,quoteBytes,attachment,email,authority,
        fingerprint:pdf.sha(Buffer.from(canonical(authority),'utf8'))};
    }
    const estimate = current.estimates.find((item) => item.id === offer.estimate_revision_id);
    const documentRow = estimate && current.documents.find((item) => item.id === estimate.document_id);
    if (!estimate || !documentRow || current.state.current_estimate_revision_id !== estimate.id
      || offer.snapshot?.estimate?.estimate_id !== estimate.id
      || offer.snapshot?.estimate?.document_id !== documentRow.id
      || offer.snapshot?.estimate?.sha256 !== documentRow.sha256
      || Number(offer.snapshot?.estimate?.revision_number) !== Number(estimate.revision_number)
      || Number(offer.snapshot?.estimate?.amount_minor) !== Number(estimate.amount_minor)
      || offer.snapshot?.estimate?.original_filename !== documentRow.original_filename
      || offer.snapshot?.estimate?.currency !== estimate.currency
      || current.state.estimate_change_state !== 'ready'
      || offer.quote_sha256 !== documentRow.sha256
      || !Array.isArray(job.attachment_ids) || job.attachment_ids.length !== 1 || job.attachment_ids[0] !== documentRow.id
      || pdf.sha(Buffer.from(postgresJsonbText(offer.snapshot), 'utf8')) !== offer.snapshot_sha256) throw Error('document_identity_mismatch');
    const quoteBytes = fromBytea(offer.quote_pdf);
    if (pdf.sha(quoteBytes) !== offer.quote_sha256) throw Error('document_identity_mismatch');
    const original = await document(caseId, documentRow.id);
    if (!original.bytes.equals(quoteBytes)) throw Error('document_identity_mismatch');
    await pdf.validatePdf(quoteBytes, offer.quote_sha256);
    const bodyTemplate = text(job.body_text, 20000);
    if (!bodyTemplate.includes('{{CONFIRMATION_URL}}')) throw Error('invalid_contract');
    const attachment = [{ filename: documentRow.original_filename, mime_type: documentRow.mime_type, data: quoteBytes.toString('base64url') }];
    const email = await confirmationMailPreview({
      caseId, actor, body: bodyTemplate.replace('{{CONFIRMATION_URL}}', CONFIRMATION_URL_PLACEHOLDER), attachments: attachment,
      ccAddresses: job.reply_binding?.cc_addresses || [], contentOnly: true
    });
    if (emailAddress(email.recipient) !== emailAddress(job.recipient) || email.subject !== job.subject
      || email.gmail_thread_id !== job.reply_binding?.thread_id
      || email.reply_source_message_id !== job.reply_binding?.reply_source_message_id
      || canonical(email.cc_addresses || []) !== canonical(job.reply_binding?.cc_addresses || [])) throw Error('stale_confirmation_preview');
    const mode = confirmationMode(offer.snapshot?.confirmation_mode);
    if (mode === DIRECT_CONFIRM_WITH_ESTIMATE && (job.reply_binding?.confirmation_mode !== mode
      || email.gmail_thread_id !== current.confirmation_preflight.gmail_thread_id)) throw Error('stale_confirmation_preview');
    const authority = {
      offer_id: offer.id, offer_version: Number(offer.version), offer_snapshot_sha256: offer.snapshot_sha256,
      outbox_id: job.id, outbox_state: job.state, recipient: job.recipient, subject: job.subject,
      body_template_sha256: pdf.sha(Buffer.from(bodyTemplate, 'utf8')), attachment_sha256: offer.quote_sha256,
      current_estimate_revision_id: current.state.current_estimate_revision_id,
      confirmation_mode: mode, gmail_thread_id: email.gmail_thread_id,
      reply_source_message_id: email.reply_source_message_id, cc: email.cc_addresses || []
    };
    return { current, offer, job, estimate, documentRow, quoteBytes, attachment, email, authority, fingerprint: pdf.sha(Buffer.from(canonical(authority), 'utf8')) };
  }

  async function confirmationPreview(input, actor) {
    const result = await confirmationAuthority(input.case_id, actor, { replace_offer_id: input.replace_offer_id, confirmation_mode: input.confirmation_mode });
    return {
      preview_route: '/api/pa-mail?surface=commercial',
      preview_kind: input.replace_offer_id ? 'replacement_not_sent' : 'new_not_sent',
      replacement_offer_id: input.replace_offer_id || null,
      fingerprint: result.fingerprint,
      confirmation_mode: result.authority.confirmation_mode,
      fingerprint_short: result.fingerprint.slice(0, 12),
      fingerprint_fields: Object.keys(result.authority),
      customer_snapshot: customerOrderPreview(result.customerSnapshot),
      service_summary: pdf.BOUND_ESTIMATE_SCOPE,
      recipient: {
        customer_name: result.customerSnapshot.customer.contact_name,
        organization: result.customerSnapshot.customer.organization,
        to: result.email.recipient, gmail_thread_id: result.email.gmail_thread_id,
        reply_source_message_id: result.email.reply_source_message_id, cc: result.email.cc_addresses || []
      },
      estimate: { ...result.customerSnapshot.estimate, bytes: result.quoteBytes.length },
      email: { subject: result.email.subject, body: result.email.body, html: result.email.html },
      versions: { customer: CUSTOMER_CONFIRMATION_TEMPLATE_VERSION, receipt: RECEIPT_TEMPLATE_VERSION }
    };
  }

  async function confirmationReceiptPreview(input, actor) {
    const result = await confirmationAuthority(input.case_id, actor, { replace_offer_id: input.replace_offer_id, confirmation_mode: input.confirmation_mode });
    if (result.fingerprint !== text(input.preview_fingerprint, 64)) throw Error('stale_confirmation_preview');
    const receipt = await createReceipt(result.customerSnapshot, result.quoteBytes);
    return { bytes: receipt.bytes, filename: `正式受注確認書_送信前プレビュー_${result.customerSnapshot.case.event_name}.pdf`, mime_type: 'application/pdf' };
  }

  async function confirmationSendPreview(input, actor) {
    const prepared = await issuedConfirmationAuthority(input, actor);
    return {
      preview_route: '/api/pa-mail?surface=commercial', preview_kind: 'issued_unsent', case_id: prepared.offer.inquiry_id,
      fingerprint: prepared.fingerprint, fingerprint_short: prepared.fingerprint.slice(0, 12),
      fingerprint_fields: Object.keys(prepared.authority), offer_id: prepared.offer.id,
      confirmation_version: Number(prepared.offer.version), outbox_id: prepared.job.id,
      customer_url_ready: true, customer_snapshot: pdf.boundQuoteScope(prepared.offer.snapshot)
        ?customerOrderPreview(prepared.offer.snapshot):prepared.offer.snapshot,
      confirmation_mode: confirmationMode(prepared.offer.snapshot?.confirmation_mode),
      service_summary: pdf.boundQuoteScope(prepared.offer.snapshot)?pdf.BOUND_ESTIMATE_SCOPE:pdf.customerServiceSummary(prepared.offer.snapshot.case),
      recipient: {
        customer_name: prepared.offer.snapshot.customer?.contact_name,
        organization: prepared.offer.snapshot.customer?.organization,
        to: prepared.email.recipient, gmail_thread_id: prepared.email.gmail_thread_id,
        reply_source_message_id: prepared.email.reply_source_message_id, cc: prepared.email.cc_addresses || []
      },
      estimate: { ...prepared.offer.snapshot.estimate, bytes: prepared.quoteBytes.length },
      email: { subject: prepared.email.subject, body: prepared.email.body, html: prepared.email.html },
      attachments: prepared.attachment.map(({filename,mime_type,size,data}) => ({filename,mime_type,size:size ?? Buffer.from(data,'base64url').length})),
      versions: { customer: CUSTOMER_CONFIRMATION_TEMPLATE_VERSION,
        receipt: prepared.offer.snapshot.customer_acknowledgement?.receipt_layout_version ?? RECEIPT_TEMPLATE_VERSION }
    };
  }

  async function archivedConfirmation(input) {
    const caseId = uuid(input.case_id);
    const offerId = uuid(input.offer_id);
    const inquiry = await mail.getInquiry(caseId, fetchImpl);
    if (!inquiry || inquiry.deleted_at) throw Error('document_identity_mismatch');
    const offer = await one('pa_contract_offers', {
      id:'eq.'+offerId,inquiry_id:'eq.'+caseId,select:'id,inquiry_id,version,snapshot,snapshot_sha256,quote_pdf,quote_sha256'
    });
    if (!offer || offer.id!==offerId || offer.inquiry_id!==caseId
      || Number(input.version)!==offer.version || !offer.snapshot
      || pdf.sha(Buffer.from(postgresJsonbText(offer.snapshot),'utf8'))!==offer.snapshot_sha256) throw Error('document_identity_mismatch');
    const contract = await one('pa_contracts', {id:'eq.'+offerId,inquiry_id:'eq.'+caseId,select:'id,inquiry_id,version'});
    if (contract && (contract.id!==offerId || contract.inquiry_id!==caseId || contract.version!==offer.version)) throw Error('document_identity_mismatch');
    if (input.copy==='accepted') {
      if (!contract) throw Error('document_identity_mismatch');
      const stored = await one('pa_contract_receipts',{contract_id:'eq.'+offerId,select:'contract_id,pdf,sha256'});
      if (!stored || stored.contract_id!==offerId) throw Error('archived_receipt_missing');
      const bytes=fromBytea(stored.pdf);
      if (pdf.sha(bytes)!==stored.sha256) throw Error('document_identity_mismatch');
      return {bytes,filename:`成立控え_第${offer.version}版.pdf`,mime_type:'application/pdf'};
    }
    if (input.copy!=='issued' || offer.snapshot.quote?.sha256!==offer.quote_sha256) throw Error('document_identity_mismatch');
    const quote = fromBytea(offer.quote_pdf);
    await pdf.validatePdf(quote,offer.quote_sha256);
    const rendered = await createReceipt(offer.snapshot,quote);
    return {bytes:rendered.bytes,filename:`発行時条件から再生成_第${offer.version}版.pdf`,mime_type:'application/pdf'};
  }

  async function confirmationSendReceiptPreview(input, actor) {
    const prepared = await issuedConfirmationAuthority(input, actor);
    if (prepared.fingerprint !== text(input.preview_fingerprint, 64)) throw Error('stale_confirmation_preview');
    const receipt = await createReceipt(prepared.offer.snapshot, prepared.quoteBytes);
    return { bytes: receipt.bytes, filename: `正式受注確認書_送信前プレビュー_${prepared.offer.snapshot.case.event_name}.pdf`, mime_type: 'application/pdf' };
  }

  async function issueEstimate(input, actor) {
    const preparationMode = confirmationMode(input.confirmation_mode);
    if (preparationMode === DIRECT_CONFIRM_WITH_ESTIMATE && (input.source_kind !== 'managed_send' || input.source_sent_at)) throw Error('invalid_estimate');
    const bytes = Buffer.from(text(input.content_base64, 8000000), 'base64');
    await pdf.validatePdf(bytes, text(input.sha256, 64));
    if(input.verify_original_amount===true){
      if(preparationMode!==DIRECT_CONFIRM_WITH_ESTIMATE)throw Error('invalid_estimate');
      const extracted=await estimateAmount.extractEstimateAmount(bytes);
      if(extracted.status==='HIGH_CONFIDENCE'&&extracted.amount_minor!==Number(input.amount_minor))
        throw Error('amount_extraction_mismatch');
    }
    const body = text(input.body, 20000);
    const attachment = pdfAttachment(input.filename, bytes);
    const operationId = uuid(input.operation_id);
    if (preparationMode === DIRECT_CONFIRM_WITH_ESTIMATE) {
      const existingJob = await one('pa_commercial_outbox', { operation_id: 'eq.' + operationId, select: 'id' });
      if (existingJob) throw Error('idempotency_payload_mismatch');
      const prior = await one('pa_estimate_revisions', { operation_id: 'eq.' + operationId, select: '*' });
      if (prior) {
        const source = await document(input.case_id, prior.document_id);
        if (prior.inquiry_id !== input.case_id || prior.document_id !== input.document_id || !source.bytes.equals(bytes)
          || source.filename !== attachment.filename || Number(prior.amount_minor) !== Number(input.amount_minor)
          || prior.currency !== (input.currency || 'JPY') || prior.tax_basis !== input.tax_basis
          || canonical(prior.conditions_snapshot) !== canonical(input.conditions || {})
          || prior.source_kind !== 'managed_send' || prior.source_sent_at) throw Error('idempotency_payload_mismatch');
        return { id: prior.id, revision_number: prior.revision_number, outbox_id: null, already_committed: true };
      }
    }
    const priorJob = await one('pa_commercial_outbox', { operation_id: 'eq.' + operationId, select: '*'});
    if (priorJob) {
      const priorPreview = await mailPreview({ caseId: input.case_id, actor, body, attachments: [attachment], replySource: input.reply_source || null, ccAddresses: input.cc_addresses || [] });
      verifyComposerPreview(input, actor, priorPreview, attachment);
      const priorEstimate = await one('pa_estimate_revisions', { id: 'eq.' + priorJob.aggregate_id, select: '*' });
      const priorDocument = priorEstimate ? await one('pa_commercial_documents', { id: 'eq.' + priorEstimate.document_id, select: 'id,original_filename,sha256' }) : null;
      if (priorJob.job_kind !== 'estimate' || !priorEstimate || !priorDocument || priorDocument.id !== input.document_id
        || priorDocument.original_filename !== attachment.filename || priorDocument.sha256 !== pdf.sha(bytes)
        || Number(priorEstimate.amount_minor) !== Number(input.amount_minor) || priorEstimate.currency !== (input.currency || 'JPY')
        || priorEstimate.tax_basis !== input.tax_basis || canonical(priorEstimate.conditions_snapshot) !== canonical(input.conditions)
        || priorEstimate.source_kind !== input.source_kind || priorJob.body_text !== priorPreview.body
        || priorJob.subject !== priorPreview.subject || priorJob.recipient !== priorPreview.recipient
        || canonical(priorJob.reply_binding?.cc_addresses || []) !== canonical(priorPreview.cc_addresses || [])) throw Error('idempotency_payload_mismatch');
      return { id: priorEstimate.id, revision_number: priorEstimate.revision_number, outbox_id: priorJob.id, already_committed: true };
    }
    let preview;
    if (preparationMode === DIRECT_CONFIRM_WITH_ESTIMATE) {
      // Registering an original is not a mail operation. A manual case may
      // have no address or conversation until the confirmation is composed.
      preview = { recipient: null, subject: '', body };
    } else if (input.source_kind === 'sent_recovery') {
      const source = await one('pa_gmail_message_index', {
        inquiry_id: 'eq.' + uuid(input.case_id),
        gmail_message_id: 'eq.' + text(input.gmail_message_id, 200),
        direction: 'eq.outbound',
        select: 'gmail_message_id,gmail_thread_id,sent_at,to_addresses,attachment_metadata'
      });
      if (!source || !source.attachment_metadata?.some((item) => item.id === input.gmail_attachment_id)) throw Error('invalid_estimate');
      preview = { recipient: source.to_addresses?.[0], subject: text(input.subject, 998), body, gmail_thread_id: source.gmail_thread_id, confirmation_token: 'sent-recovery-no-send' };
    } else {
      preview = await mailPreview({ caseId: input.case_id, actor, body, attachments: [attachment], replySource: input.reply_source || null, ccAddresses: input.cc_addresses || [] });
      verifyComposerPreview(input, actor, preview, attachment);
    }
    return rpc('pa_v5_issue_estimate', {
      p_actor: actor.id, p_case: uuid(input.case_id),
      p_expected_revision: integer(input.expected_revision), p_expected_current: input.expected_current ? uuid(input.expected_current) : null,
      p_operation: operationId, p_document_id: uuid(input.document_id),
      p_filename: attachment.filename, p_mime: attachment.mime_type, p_content_base64: bytes.toString('base64'),
      p_sha256: pdf.sha(bytes), p_amount_minor: integer(input.amount_minor, 1, 9999999999),
      p_currency: text(input.currency || 'JPY', 3), p_tax_basis: text(input.tax_basis, 20),
      p_conditions: object(input.conditions || {}), p_source_kind: text(input.source_kind, 30),
      p_source_sent_at: input.source_sent_at || null, p_recipient: preview.recipient,
      p_subject: preview.subject, p_body: preview.body,
      p_reply_binding: preparationMode === DIRECT_CONFIRM_WITH_ESTIMATE ? { confirmation_mode: preparationMode }
        : input.source_kind === 'sent_recovery' ? {} : replyBinding(preview)
    });
  }

  async function beginRevision(input, actor) {
    return rpc('pa_v5_begin_estimate_revision', {
      p_actor: actor.id, p_case: uuid(input.case_id), p_expected_revision: integer(input.expected_revision),
      p_operation: uuid(input.operation_id), p_reason: text(input.reason, 2000)
    });
  }

  async function issueConfirmation(input, actor) {
    requireContractOperations();
    const mode = confirmationMode(input.confirmation_mode);
    const operationId = uuid(input.operation_id);
    const priorJob = await one('pa_commercial_outbox', { operation_id: 'eq.' + operationId, select: '*' });
    if (priorJob) {
      const priorOffer = await one('pa_contract_offers', { id: 'eq.' + priorJob.aggregate_id, select: '*' });
      if (priorJob.job_kind !== 'confirmation' || !priorOffer || priorOffer.inquiry_id !== input.case_id
        || confirmationMode(priorOffer.snapshot?.confirmation_mode) !== mode
        || priorOffer.snapshot?.customer_acknowledgement?.preview_fingerprint !== input.preview_fingerprint) throw Error('idempotency_payload_mismatch');
      return { id: priorOffer.id, version: priorOffer.version, outbox_id: priorJob.id, already_committed: true, secret_url_returned_once: null };
    }
    let prepared;
    try {
      prepared = await confirmationAuthority(input.case_id, actor, { confirmation_mode: mode, operation_id: operationId });
    } catch (error) {
      if (['invalid_contract', 'estimate_not_found', 'document_identity_mismatch', 'gmail_thread_not_linked', 'reply_target_unavailable', 'invalid_reply_source', 'confirmation_already_active', 'contract_already_accepted'].includes(error.message)) {
        throw Error('stale_confirmation_preview');
      }
      throw error;
    }
    if (prepared.fingerprint !== text(input.preview_fingerprint, 64)) throw Error('stale_confirmation_preview');
    const { current, estimate, inquiry, agreement, bodyTemplate } = prepared;
    const token = crypto.randomBytes(32).toString('hex');
    const origin = String(process.env.PA_PUBLIC_ORIGIN || 'https://ara-tech.cc').replace(/\/+$/u, '');
    const confirmationUrl = origin + '/pa-contract.html#' + token;
    const body = bodyTemplate.replace('{{CONFIRMATION_URL}}', confirmationUrl);
    let preview;
    try {
      preview = await confirmationMailPreview({ caseId: input.case_id, actor, body, attachments: prepared.confirmationAttachment, ccAddresses: prepared.email.cc_addresses || [] });
    } catch (error) {
      if (['invalid_reply_cc', 'gmail_thread_not_linked', 'reply_target_unavailable', 'invalid_reply_source'].includes(error.message)) throw Error('stale_confirmation_preview');
      throw error;
    }
    if (preview.gmail_thread_id !== prepared.email.gmail_thread_id || preview.reply_source_message_id !== prepared.email.reply_source_message_id
      || preview.recipient !== prepared.email.recipient || preview.subject !== prepared.email.subject) throw Error('stale_confirmation_preview');
    const offerId = crypto.randomUUID();
    let result;
    try {
      result = await rpc('pa_v5_issue_confirmation', {
        p_actor: actor.id, p_case: uuid(input.case_id), p_expected_revision: current.state.revision,
        p_estimate: uuid(estimate.id), p_offer: offerId, p_operation: operationId,
        p_token_hash: pdf.sha(token), p_secret_envelope: encryptSecret(confirmationUrl),
        p_snapshot: {
          snapshot_schema_version: FORMAL_SNAPSHOT_VERSION,
          confirmation_mode: mode,
          preview_binding: { case_updated_at: inquiry.updated_at, estimate_id: estimate.id, revision_number: Number(estimate.revision_number), amount_minor: Number(estimate.amount_minor), document_id: prepared.documentRow.id, filename: prepared.documentRow.original_filename, sha256: prepared.documentRow.sha256, thread_id: preview.gmail_thread_id },
          customer_acknowledgement: { estimate_revision_id: estimate.id, amount_minor: Number(estimate.amount_minor), source: 'owner_pre_issue_preview', preview_fingerprint: prepared.fingerprint,
            quote_scope: prepared.customerSnapshot.customer_acknowledgement.quote_scope },
          conditions: estimate.conditions_snapshot,
          ...agreement
        },
        p_recipient: preview.recipient, p_subject: preview.subject,
        p_body: bodyTemplate, p_reply_binding: { ...replyBinding(preview), confirmation_mode: mode }
      });
    } catch (error) {
      if (['commercial_state_changed', 'confirmation_already_active', 'contract_already_accepted', 'estimate_not_found', 'document_identity_mismatch', 'estimate_delivery_not_confirmed', 'invalid_contract'].includes(error.message)) throw Error('stale_confirmation_preview');
      throw error;
    }
    return { ...result, secret_url_returned_once: result.already_committed ? null : confirmationUrl };
  }

  async function issueDirectConfirmationAndSend(input, actor) {
    if (input.confirmation_mode !== DIRECT_CONFIRM_WITH_ESTIMATE) throw Error('invalid_contract');
    const issued = await issueConfirmation(input, actor);
    // A repeated final operation reports the existing outcome, including unknown.
    // Only a separate, newly approved send operation may retry a definite failure.
    if (issued.already_committed) {
      const job = await one('pa_commercial_outbox', { id: 'eq.' + issued.outbox_id, select: 'state,provider_message_id' });
      return { id: issued.id, outbox_id: issued.outbox_id, ...job, already_committed: true };
    }
    const prepared = await issuedConfirmationAuthority({ case_id: input.case_id, offer_id: issued.id }, actor);
    const sent = await dispatch({ case_id: input.case_id, offer_id: issued.id, job_id: issued.outbox_id, preview_fingerprint: prepared.fingerprint }, actor);
    return { id: issued.id, outbox_id: issued.outbox_id, ...sent };
  }

  async function replaceConfirmation(input, actor) {
    requireContractOperations();
    const operationId = uuid(input.operation_id);
    const oldOfferId = uuid(input.old_offer_id);
    const priorJob = await one('pa_commercial_outbox', { operation_id: 'eq.' + operationId, select: '*' });
    if (priorJob) {
      const priorOffer = await one('pa_contract_offers', { id: 'eq.' + priorJob.aggregate_id, select: '*' });
      if (priorJob.job_kind !== 'confirmation' || !priorOffer || priorOffer.inquiry_id !== input.case_id
        || priorOffer.snapshot?.customer_acknowledgement?.replaced_offer_id !== oldOfferId) {
        throw Error('idempotency_payload_mismatch');
      }
      return { id: priorOffer.id, version: priorOffer.version, outbox_id: priorJob.id,
        replaced_offer_id: oldOfferId, already_committed: true, secret_url_returned_once: null };
    }
    let prepared;
    try {
      prepared = await confirmationAuthority(input.case_id, actor, { replace_offer_id: oldOfferId, operation_id: operationId });
    } catch (error) {
      if (['invalid_contract', 'estimate_not_found', 'document_identity_mismatch', 'gmail_thread_not_linked',
        'reply_target_unavailable', 'invalid_reply_source', 'replacement_target_changed',
        'contract_already_accepted', 'confirmation_delivery_in_progress'].includes(error.message)) {
        throw Error('stale_confirmation_preview');
      }
      throw error;
    }
    if (prepared.fingerprint !== text(input.preview_fingerprint, 64)) throw Error('stale_confirmation_preview');
    const { current, estimate, agreement, bodyTemplate } = prepared;
    const token = crypto.randomBytes(32).toString('hex');
    const origin = String(process.env.PA_PUBLIC_ORIGIN || 'https://ara-tech.cc').replace(/\/+$/u, '');
    const confirmationUrl = origin + '/pa-contract.html#' + token;
    const body = bodyTemplate.replace('{{CONFIRMATION_URL}}', confirmationUrl);
    let preview;
    try {
      preview = await confirmationMailPreview({ caseId: input.case_id, actor, body,
        attachments: prepared.confirmationAttachment, ccAddresses: prepared.email.cc_addresses || [] });
    } catch (error) {
      if (['invalid_reply_cc', 'gmail_thread_not_linked', 'reply_target_unavailable', 'invalid_reply_source'].includes(error.message)) {
        throw Error('stale_confirmation_preview');
      }
      throw error;
    }
    if (preview.gmail_thread_id !== prepared.email.gmail_thread_id
      || preview.reply_source_message_id !== prepared.email.reply_source_message_id
      || preview.recipient !== prepared.email.recipient || preview.subject !== prepared.email.subject) {
      throw Error('stale_confirmation_preview');
    }
    const offerId = crypto.randomUUID();
    let result;
    try {
      result = await rpc('pa_v5_replace_confirmation', {
        p_actor: actor.id, p_case: uuid(input.case_id), p_expected_revision: current.state.revision,
        p_old_offer: oldOfferId, p_expected_old_version: integer(input.expected_old_version, 1),
        p_estimate: uuid(estimate.id), p_offer: offerId, p_operation: operationId,
        p_reason: text(input.reason, 2000), p_token_hash: pdf.sha(token),
        p_secret_envelope: encryptSecret(confirmationUrl),
        p_snapshot: {
          snapshot_schema_version: FORMAL_SNAPSHOT_VERSION,
          confirmation_mode: prepared.authority.confirmation_mode,
          preview_binding: { case_updated_at: prepared.inquiry.updated_at, estimate_id: estimate.id, revision_number: Number(estimate.revision_number), amount_minor: Number(estimate.amount_minor), document_id: prepared.documentRow.id, filename: prepared.documentRow.original_filename, sha256: prepared.documentRow.sha256, thread_id: preview.gmail_thread_id },
          customer_acknowledgement: { estimate_revision_id: estimate.id, amount_minor: Number(estimate.amount_minor),
            source: 'owner_confirmation_replacement_preview', preview_fingerprint: prepared.fingerprint,
            replaced_offer_id: oldOfferId, quote_scope: prepared.customerSnapshot.customer_acknowledgement.quote_scope },
          conditions: estimate.conditions_snapshot,
          ...agreement
        },
        p_recipient: preview.recipient, p_subject: preview.subject,
        p_body: bodyTemplate, p_reply_binding: { ...replyBinding(preview), confirmation_mode: prepared.authority.confirmation_mode }
      });
    } catch (error) {
      if (['commercial_state_changed', 'confirmation_already_active', 'contract_already_accepted',
        'estimate_not_found', 'document_identity_mismatch', 'estimate_delivery_not_confirmed',
        'invalid_contract', 'invalid_confirmation_replacement', 'replacement_target_changed',
        'accepted_contract_immutable', 'confirmation_delivery_in_progress'].includes(error.message)) {
        throw Error('stale_confirmation_preview');
      }
      throw error;
    }
    return { ...result, secret_url_returned_once: result.already_committed ? null : confirmationUrl };
  }

  async function createBilling(input, actor) {
    const separate = input.invoice_policy === 'separate_pdf';
    const bytes = separate ? Buffer.from(text(input.content_base64, 8000000), 'base64') : null;
    if (bytes) await pdf.validatePdf(bytes, text(input.sha256, 64));
    const operationId = uuid(input.operation_id);
    const priorBilling = await one('pa_billings', { operation_id: 'eq.' + operationId, select: '*' });
    if (priorBilling) {
      const priorDocument = priorBilling.invoice_document_id ? await one('pa_commercial_documents', { id: 'eq.' + priorBilling.invoice_document_id, select: 'id,original_filename,sha256' }) : null;
      if (priorBilling.contract_id !== input.contract_id || priorBilling.estimate_revision_id !== input.estimate_revision_id
        || Number(priorBilling.amount_minor) !== Number(input.amount_minor) || priorBilling.invoice_policy !== input.invoice_policy
        || String(priorBilling.due_date || '') !== String(input.due_date || '') || canonical(priorBilling.due_basis) !== canonical(input.due_basis)
        || canonical(priorBilling.agreement_evidence) !== canonical(input.agreement_evidence)
        || (separate && (!priorDocument || priorDocument.id !== input.document_id || priorDocument.original_filename !== input.filename || priorDocument.sha256 !== pdf.sha(bytes)))) {
        throw Error('idempotency_payload_mismatch');
      }
      const priorJob = await one('pa_commercial_outbox', { operation_id: 'eq.' + operationId, select: 'id' });
      return { id: priorBilling.id, billing_number: priorBilling.billing_number, outbox_id: priorJob?.id || null, already_committed: true };
    }
    let preview = { recipient: null, subject: null, body: null, gmail_thread_id: null, confirmation_token: null };
    if (separate) {
      const attachment = pdfAttachment(input.filename, bytes);
      preview = await mailPreview({
        caseId: input.case_id, actor, body: text(input.body, 20000),
        attachments: [attachment],
        replySource: input.reply_source || null, ccAddresses: input.cc_addresses || []
      });
      verifyComposerPreview(input, actor, preview, attachment);
    }
    return rpc('pa_v5_create_billing', {
      p_actor: actor.id, p_case: uuid(input.case_id), p_expected_revision: integer(input.expected_revision),
      p_operation: operationId, p_contract: uuid(input.contract_id), p_estimate: uuid(input.estimate_revision_id),
      p_amount_minor: integer(input.amount_minor, 0, 9999999999), p_policy: text(input.invoice_policy, 30),
      p_document_id: separate ? uuid(input.document_id) : null, p_filename: separate ? text(input.filename, 500) : null,
      p_content_base64: separate ? bytes.toString('base64') : null, p_sha256: separate ? pdf.sha(bytes) : null,
      p_due: input.due_date || null, p_due_basis: object(input.due_basis),
      p_customer_planned: input.customer_planned_payment_on || null, p_evidence: object(input.agreement_evidence),
      p_recipient: preview.recipient, p_subject: preview.subject, p_body: preview.body,
      p_reply_binding: separate ? replyBinding(preview) : {}
    });
  }

  async function recoveryCandidates(caseId) {
    uuid(caseId);
    await mail.getInquiry(caseId, fetchImpl);
    const messages = await rows('pa_gmail_message_index', {
      inquiry_id: 'eq.' + caseId, direction: 'eq.outbound',
      select: 'gmail_message_id,gmail_thread_id,message_source,subject,sent_at,indexed_at,to_addresses,attachment_metadata',
      order: 'sent_at.desc', limit: '100'
    });
    const evidence = await rows('pa_estimate_delivery_evidence', {
      inquiry_id: 'eq.' + caseId,
      select: 'estimate_revision_id,gmail_message_id,gmail_attachment_id,source_sent_at,recorded_at', limit: '200'
    });
    const managed = await gmail.managedReplyMetadata(caseId, fetchImpl);
    return messages.flatMap((message) => (message.attachment_metadata || [])
      .filter((item) => String(item.mime_type || '').split(';')[0].toLowerCase() === 'application/pdf')
      .map((item, index) => ({
        gmail_message_id: message.gmail_message_id, gmail_thread_id: message.gmail_thread_id,
        gmail_attachment_id: item.id,
        filename: message.message_source === 'pa_case_manager' && managed.get(message.gmail_message_id)?.[index]
          ? managed.get(message.gmail_message_id)[index]
          : item.original_filename || item.filename,
        size: item.size || null,
        subject: message.subject, source_sent_at: message.sent_at || message.indexed_at,
        existing: evidence.find((row) => row.gmail_message_id === message.gmail_message_id && row.gmail_attachment_id === item.id) || null
      })));
  }

  async function recoveryPreview(input) {
    const binary = await gmail.getAttachmentBinary({
      inquiryId: uuid(input.case_id), gmailMessageId: text(input.gmail_message_id, 200),
      gmailAttachmentId: text(input.gmail_attachment_id, 500)
    }, fetchImpl);
    if (binary.mime_type !== 'application/pdf') throw Error('invalid_estimate_recovery');
    await pdf.validatePdf(binary.bytes, pdf.sha(binary.bytes));
    return {
      original_filename: binary.filename,
      mime_type: binary.mime_type,
      size: binary.size,
      amount_extraction: await estimateAmount.extractEstimateAmount(binary.bytes)
    };
  }

  async function recoverEstimate(input, actor) {
    const binary = await gmail.getAttachmentBinary({
      inquiryId: uuid(input.case_id), gmailMessageId: text(input.gmail_message_id, 200),
      gmailAttachmentId: text(input.gmail_attachment_id, 500)
    }, fetchImpl);
    if (binary.mime_type !== 'application/pdf') throw Error('invalid_estimate_recovery');
    await pdf.validatePdf(binary.bytes, pdf.sha(binary.bytes));
    const extraction = await estimateAmount.extractEstimateAmount(binary.bytes);
    const amountMinor = integer(input.amount_minor, 1, 9999999999);
    if (extraction.status === 'HIGH_CONFIDENCE' && extraction.amount_minor !== amountMinor) throw Error('amount_extraction_mismatch');
    const result = await rpc('pa_v5_import_sent_estimate', {
      p_actor: actor.id, p_case: input.case_id, p_expected_revision: integer(input.expected_revision),
      p_expected_current: input.expected_current ? uuid(input.expected_current) : null,
      p_operation: uuid(input.operation_id), p_mode: text(input.mode, 20), p_document_id: uuid(input.document_id),
      p_filename: binary.filename, p_content_base64: binary.bytes.toString('base64'), p_sha256: pdf.sha(binary.bytes),
      p_amount_minor: amountMinor, p_currency: text(input.currency || 'JPY', 3),
      p_tax_basis: text(input.tax_basis, 20), p_conditions: object(input.conditions || {}),
      p_gmail_message_id: text(input.gmail_message_id, 200), p_gmail_attachment_id: text(input.gmail_attachment_id, 500)
    });
    return { ...result, original_filename: binary.filename, amount_extraction: extraction };
  }

  const correctEstimate = (input, actor) => rpc('pa_v5_correct_estimate_import', {
    p_actor: actor.id, p_case: uuid(input.case_id), p_estimate: uuid(input.estimate_revision_id),
    p_expected_revision: integer(input.expected_revision), p_operation: uuid(input.operation_id), p_reason: text(input.reason, 2000)
  });

  async function remindConfirmation(input, actor) {
    requireContractOperations();
    const bodyTemplate = text(input.body_template, 20000);
    if (!bodyTemplate.includes('{{CONFIRMATION_URL}}')) throw Error('invalid_confirmation_reminder');
    const original = await one('pa_commercial_outbox', {
      aggregate_id: 'eq.' + uuid(input.offer_id), job_kind: 'eq.confirmation', state: 'eq.sent',
      select: 'secret_envelope'
    });
    if (!original?.secret_envelope) throw Error('confirmation_reminder_secret_unavailable');
    const confirmationUrl = decryptSecret(original.secret_envelope);
    const preview = await mailPreview({
      caseId: input.case_id, actor,
      body: bodyTemplate.replace('{{CONFIRMATION_URL}}', confirmationUrl),
      replySource: input.reply_source || null, ccAddresses: input.cc_addresses || []
    });
    return rpc('pa_v5_queue_confirmation_reminder', {
      p_actor: actor.id, p_case: uuid(input.case_id), p_offer: uuid(input.offer_id),
      p_expected_revision: integer(input.expected_revision), p_operation: uuid(input.operation_id),
      p_subject: preview.subject, p_body: bodyTemplate, p_reply_binding: replyBinding(preview)
    });
  }

  async function createChangeProposal(input, actor) {
    const bytes = Buffer.from(text(input.content_base64, 8000000), 'base64');
    await pdf.validatePdf(bytes, text(input.sha256, 64));
    const attachment = pdfAttachment(input.filename,bytes);
    const preview = await mailPreview({
      caseId: input.case_id, actor, body: text(input.body, 20000), attachments: [attachment],
      replySource: input.reply_source || null, ccAddresses: input.cc_addresses || []
    });
    verifyComposerPreview(input,actor,preview,attachment);
    return rpc('pa_v5_create_change_proposal', {
      p_actor: actor.id, p_case: uuid(input.case_id), p_expected_revision: integer(input.expected_revision),
      p_operation: uuid(input.operation_id), p_contract: uuid(input.contract_id),
      p_estimate: uuid(input.estimate_revision_id), p_document: uuid(input.document_id),
      p_filename: attachment.filename, p_content_base64: bytes.toString('base64'), p_sha256: pdf.sha(bytes),
      p_amount_minor: integer(input.amount_minor, -9999999999, 9999999999), p_currency: text(input.currency || 'JPY', 3),
      p_tax_basis: text(input.tax_basis, 20), p_conditions: object(input.conditions),
      p_recipient: preview.recipient, p_subject: preview.subject, p_body: preview.body, p_reply_binding: replyBinding(preview)
    });
  }

  const recordChangeAgreement = (input, actor) => rpc('pa_v5_record_change_agreement', {
    p_actor: actor.id, p_case: uuid(input.case_id), p_change: uuid(input.change_order_id),
    p_expected_revision: integer(input.expected_revision), p_operation: uuid(input.operation_id), p_evidence: object(input.evidence)
  });
  const applyBillingChange = (input,actor) => rpc('paui132_apply_billing_change',{
    p_actor:actor.id,p_case:uuid(input.case_id),p_billing:uuid(input.billing_id),p_change:uuid(input.change_order_id),
    p_expected_revision:integer(input.expected_revision),p_operation:uuid(input.operation_id),p_evidence:object(input.evidence)
  });
  const recordRefund = (input,actor) => rpc('paui132_record_refund',{
    p_actor:actor.id,p_case:uuid(input.case_id),p_billing:uuid(input.billing_id),p_expected_revision:integer(input.expected_revision),
    p_operation:uuid(input.operation_id),p_amount_minor:integer(input.amount_minor,1,9999999999),p_refund_date:text(input.refund_date,10),
    p_method:text(input.method,20),p_evidence:text(input.evidence,2000)
  });
  const recordCancellationSettlement = (input,actor) => rpc('paui132_record_cancellation_settlement',{
    p_actor:actor.id,p_case:uuid(input.case_id),p_contract:uuid(input.contract_id),p_expected_revision:integer(input.expected_revision),
    p_operation:uuid(input.operation_id),p_fee_minor:integer(input.fee_minor,0,9999999999),p_evidence:object(input.evidence)
  });

  async function orderMailAuthority(job) {
    if(job.job_kind==='estimate')return true;
    if(!['confirmation','accept_receipt'].includes(job.job_kind))return false;
    const binding=job.reply_binding||{};
    if(job.job_kind==='confirmation'&&!binding.order_contract_type)return false;
    const table=job.job_kind==='confirmation'?'pa_contract_offers':'pa_contracts';
    const order=await one(table,{id:'eq.'+job.aggregate_id,inquiry_id:'eq.'+job.inquiry_id,select:'snapshot'});
    const terms=order?.snapshot?.terms;
    if(!terms?.contract_type)return false;
    if(pdf.sha(String(terms.terms_text||''))!==terms.terms_sha256||order.snapshot.recipient!==job.recipient
       ||(job.job_kind==='confirmation'&&(binding.order_contract_type!==terms.contract_type||binding.order_terms_sha256!==terms.terms_sha256)))throw Error('invalid_contract');
    return true;
  }

  const defaultTransport = async (job, attachments, deliveryTrace, internal = {}) => {
    deliveryTrace.phase = 'adapter_validation';
    const adapter = String(process.env.PA_MAIL_ADAPTER || '').trim();
    if (adapter === 'fake') {
      if (!isLocalUrl(mail.supabaseConfig().url)) throw Error('fake_adapter_requires_local_db');
      return { gmail_message_id: 'fake-' + job.id, gmail_thread_id: 'fake-thread-' + job.inquiry_id };
    }
    if (adapter !== 'gmail') throw Error('mail_adapter_not_configured');
    deliveryTrace.phase = 'secret_resolution';
    let body = job.body_text;
    if (job.secret_envelope) body = body.replace('{{CONFIRMATION_URL}}', decryptSecret(job.secret_envelope));
    if (['confirmation','estimate','invoice'].includes(job.job_kind) && job.reply_binding?.delivery_mode === 'new_message') {
      return gmail.sendNewCommercial({inquiryId:job.inquiry_id,actorId:job.actor_id,recipient:job.recipient,
        subject:job.subject,body,attachments,jobId:job.id,deliveryTrace,
        allowCancelledInvoice:job.job_kind==='invoice'&&job.reply_binding?.purpose==='invoice',allowOrderCase:await orderMailAuthority(job)},fetchImpl);
    }
    if (job.job_kind === 'confirmation' && job.reply_binding?.delivery_mode === 'standalone_production_e2e') {
      deliveryTrace.phase = 'production_e2e_guard';
      const metadata = await productionE2eMetadata(job.inquiry_id);
      if (!metadata
        || emailAddress(job.recipient) !== 'tonokun@gmail.com'
        || emailAddress(metadata.allowed_recipient) !== emailAddress(job.recipient)
        || metadata.source_confirmation_subject !== job.subject) throw Error('invalid_production_e2e_test');
      const recovery = internal.legacyRecoveryAuthorization;
      if (recovery && (recovery.job_id !== job.id || job.id !== legacyRecoveryAuthority.outbox_id
        || job.inquiry_id !== legacyRecoveryAuthority.case_id || job.aggregate_id !== legacyRecoveryAuthority.offer_id)) {
        throw Error('production_e2e_recovery_blocked');
      }
      return gmail.sendStandalone({
        inquiryId: job.inquiry_id, actorId: job.actor_id, body, attachments,
        confirmationToken: recovery?.confirmation_token || job.reply_binding.confirmation_token,
        attachmentAuthority: recovery?.attachment_authority,
        subjectOverride: job.subject, jobId: job.id, deliveryTrace
      }, fetchImpl);
    }
    if(job.job_kind==='accept_receipt'){
      const binding=job.reply_binding||{};
      if (binding.delivery_mode === 'new_message') {
        const [contract,source] = await Promise.all([
          one('pa_contracts',{id:'eq.'+job.aggregate_id,inquiry_id:'eq.'+job.inquiry_id,select:'snapshot'}),
          one('pa_commercial_outbox',{aggregate_id:'eq.'+job.aggregate_id,inquiry_id:'eq.'+job.inquiry_id,job_kind:'eq.confirmation',select:'recipient,reply_binding'})
        ]);
        if (!contract || !source || contract.snapshot?.recipient !== job.recipient || source.recipient !== job.recipient
          || source.reply_binding?.delivery_mode !== 'new_message') throw Error('recipient_changed');
        return gmail.sendNewCommercial({inquiryId:job.inquiry_id,actorId:job.actor_id,recipient:job.recipient,
          subject:job.subject,body,attachments,jobId:job.id,deliveryTrace,allowOrderCase:await orderMailAuthority(job)},fetchImpl);
      }
      const options={inquiryId:job.inquiry_id,actorId:job.actor_id,body,attachments,mode:'normal',ccAddresses:binding.cc_addresses||[],subjectOverride:job.subject,deliveryTrace,
        ...(binding.reply_source_explicit?{replySourceMessageId:binding.reply_source_message_id,replySourceThreadId:binding.reply_source_thread_id}:{})};
      const preview=await gmail.replyPreview(options,fetchImpl);
      if(emailAddress(preview.recipient)!==emailAddress(job.recipient))throw Error('recipient_changed');
      return gmail.sendReply({...options,confirmationToken:preview.confirmation_token},fetchImpl);
    }
    if (job.job_kind === 'confirmation') {
      const fresh = await confirmationMailPreview({
        caseId: job.inquiry_id, actor: { id: job.actor_id }, body, attachments,
        ccAddresses: job.reply_binding?.cc_addresses || []
      });
      if (emailAddress(fresh.recipient) !== emailAddress(job.recipient) || fresh.subject !== job.subject
        || fresh.gmail_thread_id !== job.reply_binding?.thread_id
        || fresh.reply_source_message_id !== job.reply_binding?.reply_source_message_id
        || canonical(fresh.cc_addresses || []) !== canonical(job.reply_binding?.cc_addresses || [])) throw Error('recipient_changed');
      return gmail.sendReply({
        inquiryId: job.inquiry_id, actorId: job.actor_id, body, attachments, mode: 'confirmation',
        confirmationToken: fresh.confirmation_token, deliveryTrace, ccAddresses: fresh.cc_addresses
      }, fetchImpl);
    }
    return gmail.sendReply({
      inquiryId: job.inquiry_id, actorId: job.actor_id, body, attachments,
      mode: job.job_kind === 'confirmation' ? 'confirmation' : 'normal', confirmationToken: job.reply_binding.confirmation_token,
      deliveryTrace,
      ccAddresses: job.reply_binding.cc_addresses || [],
      ...(job.reply_binding.reply_source_explicit ? {
        replySourceMessageId: job.reply_binding.reply_source_message_id,
        replySourceThreadId: job.reply_binding.reply_source_thread_id
      } : {})
    }, fetchImpl);
  };

  const newCommercialDelivery = job=>['confirmation','accept_receipt','estimate','invoice'].includes(job?.job_kind)
    && job.reply_binding?.delivery_mode==='new_message';

  async function sentCommercialMail(job, actor) {
      if (job.state !== 'sent' || !job.provider_message_id || !job.provider_thread_id) throw Error('mail_index_pending');
      let docs = [];
      if (job.job_kind === 'accept_receipt') {
        const offer=await one('pa_contract_offers',{id:'eq.'+job.aggregate_id,inquiry_id:'eq.'+job.inquiry_id,select:'version'});
        if(!offer)throw Error('document_identity_mismatch');
        const stored=await archivedConfirmation({case_id:job.inquiry_id,offer_id:job.aggregate_id,version:offer.version,copy:'accepted'});
        docs=[{filename:stored.filename,mime_type:stored.mime_type,data:stored.bytes.toString('base64url')}];
      }
      else {
        for (const id of job.attachment_ids || []) {
          const item = await document(job.inquiry_id,id);
          docs.push({filename:item.filename,mime_type:item.mime_type,data:item.bytes.toString('base64url')});
        }
        docs.push(...await loadConfirmationReferences(job));
      }
      const body = job.secret_envelope ? job.body_text.replace('{{CONFIRMATION_URL}}',decryptSecret(job.secret_envelope)) : job.body_text;
      return {inquiryId:job.inquiry_id,actorId:actor.id,recipient:job.recipient,subject:job.subject,body,attachments:docs,
        jobId:job.id,messageId:job.provider_message_id,threadId:job.provider_thread_id,allowOrderCase:await orderMailAuthority(job)};
  }

  async function projectSentConfirmation(job, actor) {
    if (!newCommercialDelivery(job)) return {};
    try {
      const deadline=AbortSignal.timeout(6500);
      const boundedFetch=(url,options={})=>fetchImpl(url,{...options,signal:options.signal?AbortSignal.any([deadline,options.signal]):deadline});
      return await gmail.projectNewCommercialDelivery(await sentCommercialMail(job,actor),boundedFetch);
    } catch { return {readback_pending:true}; }
  }

  async function readSentCommercial(input,actor) {
    const caseId=uuid(input.case_id),jobId=uuid(input.job_id);
    const job=await one('pa_commercial_outbox',{id:'eq.'+jobId,inquiry_id:'eq.'+caseId,state:'eq.sent',select:'*'});
    if(!newCommercialDelivery(job)||job.id!==jobId||job.inquiry_id!==caseId||job.state!=='sent'||
       !gmail.validGmailId(job.provider_message_id)||!gmail.validGmailId(job.provider_thread_id))throw Error('outbox_not_found');
    const [links,index]=await Promise.all([
      rows('pa_gmail_thread_links',{gmail_thread_id:'eq.'+job.provider_thread_id,select:'inquiry_id,gmail_thread_id'}),
      rows('pa_gmail_message_index',{gmail_message_id:'eq.'+job.provider_message_id,select:'inquiry_id,gmail_thread_id'})
    ]);
    if([...links,...index].some(row=>row.inquiry_id!==caseId||row.gmail_thread_id!==job.provider_thread_id))throw Error('document_identity_mismatch');
    const {message,expectedAttachments}=await gmail.verifyNewCommercialDelivery(await sentCommercialMail(job,actor),fetchImpl);
    if(input.index!==undefined){
      const file=expectedAttachments[Number(input.index)];
      if(!file)throw Error('document_identity_mismatch');
      return {bytes:Buffer.from(file.data,'base64url'),filename:file.filename,mime_type:file.mime_type};
    }
    return {inquiry_id:caseId,gmail_message_id:message.id,gmail_thread_id:message.thread_id,direction:'outbound',
      from_address:message.from_address,to_addresses:message.to_addresses,cc_addresses:message.cc_addresses,
      subject:message.subject,sent_at:message.occurred_at,body_text:message.body_text,
      attachment_metadata:message.attachments.map((file,i)=>({...file,filename:expectedAttachments[i].filename})),
      job_id:jobId,job_kind:job.job_kind,aggregate_id:job.aggregate_id};
  }

  async function dispatch(input, actor, internal = {}) {
    const jobId = uuid(input.job_id);
    if (internal.legacyRecoveryAuthorization && (jobId !== legacyRecoveryAuthority.outbox_id
      || internal.legacyRecoveryAuthorization.job_id !== jobId)) throw Error('production_e2e_recovery_blocked');
    const staged = await one('pa_commercial_outbox', {
      id: 'eq.' + jobId, select: 'id,inquiry_id,aggregate_id,job_kind,state,provider_message_id,delivery_state,provider_request_started,provider_response_received,provider_http_status'
    });
    if (!staged) throw Error('outbox_not_found');
    if (CONTRACT_DELIVERIES.has(staged.job_kind)) requireContractOperations();
    if (input.case_id !== undefined && uuid(input.case_id) !== staged.inquiry_id) throw Error('outbox_not_found');
    if (staged.job_kind === 'accept_receipt' && staged.state === 'failed') {
      const {canRetryAcceptedReceipt} = await import('../js/pa-confirmation-display.mjs');
      if (!canRetryAcceptedReceipt(staged)) throw Error('outbox_unknown_requires_reconciliation');
    }
    if (staged.job_kind === 'confirmation' && !internal.legacyRecoveryAuthorization && staged.state !== 'sent') {
      const caseId = uuid(input.case_id);
      const offerId = uuid(input.offer_id);
      if (caseId !== staged.inquiry_id || offerId !== staged.aggregate_id) throw Error('confirmation_send_authority_changed');
      const prepared = await issuedConfirmationAuthority({ case_id: caseId, offer_id: offerId }, actor);
      const fingerprint = text(input.preview_fingerprint, 64);
      if (prepared.job.id !== jobId || prepared.fingerprint !== fingerprint) throw Error('stale_confirmation_preview');
      await rpc('pa_v5_authorize_confirmation_send', {
        p_actor: actor.id, p_case: caseId, p_offer: offerId, p_job: jobId,
        p_authority_sha256: fingerprint
      });
    }
    const lease = crypto.randomUUID();
    const claimed = await rpc('pa_v5_outbox_claim', { p_actor: actor.id, p_job: jobId, p_lease: lease });
    if (claimed?.state === 'cancelled') return claimed;
    if (claimed?.already_committed && claimed.state === 'sent') {
      const completed = await one('pa_commercial_outbox', { id: 'eq.' + jobId, select: '*' });
      return { state: 'sent', provider_message_id: completed?.provider_message_id || null, provider_thread_id: completed?.provider_thread_id || null, already_committed: true,
        ...await projectSentConfirmation(completed,actor) };
    }
    const job = await one('pa_commercial_outbox', { id: 'eq.' + jobId, select: '*' });
    let sent;
    const deliveryTrace = { phase: 'attachment_loading', provider_request_started: false, provider_response_received: false, provider_http_status: null };
    try {
      let documents=[];
      if(job.job_kind==='accept_receipt')documents=await require('./_pa-contract.cjs').createService({fetchImpl}).receiptAttachments(job.inquiry_id,job.aggregate_id);
      else for (const id of job.attachment_ids || []) {
        const source = await document(job.inquiry_id, id);
        if (job.job_kind === 'confirmation' || job.job_kind === 'confirmation_reminder') {
          const offer = await one('pa_contract_offers', { id: 'eq.' + job.aggregate_id, inquiry_id: 'eq.' + job.inquiry_id, select: 'quote_pdf,quote_sha256,snapshot' });
          if (!offer || !source.bytes.equals(fromBytea(offer.quote_pdf)) || pdf.sha(source.bytes) !== offer.quote_sha256
            || source.filename !== offer.snapshot?.quote?.filename) throw Error('document_identity_mismatch');
        }
        documents.push({ filename: source.filename, mime_type: source.mime_type, data: source.bytes.toString('base64url') });
      }
      if (['confirmation','estimate','invoice'].includes(job.job_kind) && job.reply_binding?.delivery_mode === 'new_message') {
        documents.push(...await loadConfirmationReferences(job));
        documents = mail.normalizeReplyAttachments(documents);
      }
      if (sendTransport) {
        deliveryTrace.phase = 'provider_request';
        deliveryTrace.provider_request_started = true;
      }
      sent = sendTransport
        ? await sendTransport({ ...job, actor_id: actor.id }, documents, deliveryTrace, internal)
        : await defaultTransport({ ...job, actor_id: actor.id }, documents, deliveryTrace, internal);
      if (sent?.production_e2e_standalone) {
        deliveryTrace.phase = 'post_send_failpoint';
        const failpoint = await rpc('pa_production_e2e_consume_failpoint', {
          p_actor: actor.id, p_case: job.inquiry_id, p_job: job.id
        });
        if (failpoint?.fired) throw Error('production_e2e_after_gmail_send');
        deliveryTrace.phase = 'gmail_thread_link';
        await gmail.manualLink({
          inquiryId: job.inquiry_id, gmailThreadId: sent.gmail_thread_id,
          conversationRole: 'primary_conversation', actorId: actor.id
        }, fetchImpl);
      }
    } catch (error) {
      let failure = deliveryFailureDetails(error, deliveryTrace);
      if ((job.job_kind === 'accept_receipt' || job.reply_binding?.confirmation_mode === DIRECT_CONFIRM_WITH_ESTIMATE || ['estimate','invoice'].includes(job.reply_binding?.purpose))
        && deliveryTrace.provider_request_started
        && (deliveryTrace.provider_http_status === 408 || deliveryTrace.provider_http_status >= 500
          || (deliveryTrace.provider_http_status >= 200 && deliveryTrace.provider_http_status < 300))) {
        // A successful provider response followed by parsing/audit/sync failure
        // may already have delivered this mail. Never make it retryable.
        failure = { ...failure, state: 'unknown', deliveryState: 'unknown_after_provider_start' };
      }
      await finishOutbox({
        p_actor: actor.id, p_job: jobId, p_lease: lease, p_state: failure.state,
        p_message: sent?.gmail_message_id || null, p_thread: sent?.gmail_thread_id || null,
        p_error: failure.state === 'unknown' ? 'mail_outcome_unknown' : failure.failureCode,
        p_delivery_state: failure.deliveryState, p_failure_phase: failure.phase,
        p_failure_code: failure.failureCode, p_safe_message: failure.safeMessage,
        p_provider_started: failure.providerRequestStarted, p_provider_response: failure.providerResponseReceived,
        p_provider_status: failure.providerHttpStatus
      });
      throw error;
    }
    try {
      await finishOutbox({
        p_actor: actor.id, p_job: jobId, p_lease: lease, p_state: 'sent', p_message: sent.gmail_message_id, p_thread: sent.gmail_thread_id, p_error: null,
        p_delivery_state: 'sent', p_failure_phase: null, p_failure_code: null, p_safe_message: null,
        p_provider_started: true, p_provider_response: true, p_provider_status: deliveryTrace.provider_http_status || 200
      });
      const completed = await one('pa_commercial_outbox', {id:'eq.'+jobId,select:'*'});
      return { state: 'sent', provider_message_id: sent.gmail_message_id, provider_thread_id: sent.gmail_thread_id, ...await projectSentConfirmation(completed,actor) };
    } catch {
      const recorded = await one('pa_commercial_outbox', { id: 'eq.' + jobId, select: 'state,provider_message_id' }).catch(() => null);
      if (recorded?.state === 'sent' && recorded.provider_message_id === sent.gmail_message_id) {
        const completed = await one('pa_commercial_outbox', {id:'eq.'+jobId,select:'*'});
        return { state: 'sent', provider_message_id: sent.gmail_message_id, provider_thread_id: sent.gmail_thread_id, already_committed: true, finish_response_recovered: true,
          ...await projectSentConfirmation(completed,actor) };
      }
      await finishOutbox({
        p_actor: actor.id, p_job: jobId, p_lease: lease, p_state: 'unknown',
        p_message: sent?.gmail_message_id || null, p_thread: sent?.gmail_thread_id || null, p_error: 'mail_outcome_unknown',
        p_delivery_state: 'unknown_after_provider_start', p_failure_phase: 'outbox_finish',
        p_failure_code: 'mail_outcome_unknown', p_safe_message: '送信後の保存結果を確定できません。',
        p_provider_started: true, p_provider_response: true, p_provider_status: deliveryTrace.provider_http_status || 200
      }).catch(() => null);
      throw Error('mail_outcome_unknown');
    }
  }

  const createProductionE2eClone = (input, actor) => rpc('pa_production_e2e_clone_case', {
    p_actor: actor.id,
    p_source_case: uuid(input.source_case_id),
    p_allowed_recipient: emailAddress(input.allowed_recipient),
    p_operation: uuid(input.operation_id)
  });

  const armProductionE2eFailpoint = (input, actor) => rpc('pa_production_e2e_arm_failpoint', {
    p_actor: actor.id, p_case: uuid(input.case_id), p_operation: uuid(input.operation_id)
  });

  async function reconcileProductionE2eUnknown(input, actor) {
    const caseId = uuid(input.case_id);
    const jobId = uuid(input.job_id);
    const [metadata, job] = await Promise.all([
      productionE2eMetadata(caseId),
      one('pa_commercial_outbox', { id: 'eq.' + jobId, inquiry_id: 'eq.' + caseId, select: '*' })
    ]);
    if (!metadata || !job || job.job_kind !== 'confirmation'
      || !['unknown', 'sent'].includes(job.state)
      || emailAddress(job.recipient) !== 'tonokun@gmail.com') throw Error('invalid_production_e2e_test');
    const evidence = await gmail.findStandaloneDelivery({ jobId, recipient: job.recipient, subject: job.subject }, fetchImpl);
    if (job.state === 'sent') {
      if (job.provider_message_id !== evidence.gmail_message_id || job.provider_thread_id !== evidence.gmail_thread_id) {
        throw Error('production_e2e_delivery_mismatch');
      }
      return { state: 'sent', already_committed: true, ...evidence };
    }
    const result = await rpc('pa_production_e2e_reconcile_unknown', {
      p_actor: actor.id, p_case: caseId, p_job: jobId,
      p_message: evidence.gmail_message_id, p_thread: evidence.gmail_thread_id,
      p_sent_at: evidence.sent_at
    });
    await gmail.manualLink({
      inquiryId: caseId, gmailThreadId: evidence.gmail_thread_id,
      conversationRole: 'primary_conversation', actorId: actor.id
    }, fetchImpl);
    return { ...result, ...evidence };
  }

  async function legacyConfirmationRecoveryEvidence(caseId, jobId, actor, gmailSentCount) {
    if (caseId !== legacyRecoveryAuthority.case_id || jobId !== legacyRecoveryAuthority.outbox_id) {
      legacyRecoveryBlocked('identity_mismatch');
    }
    const [metadata, job, offers, tokens, contracts, estimate, document, state, inquiry] = await Promise.all([
      productionE2eMetadata(caseId),
      one('pa_commercial_outbox', { id: 'eq.' + jobId, inquiry_id: 'eq.' + caseId, select: '*' }),
      rows('pa_contract_offers', { inquiry_id: 'eq.' + caseId, select: 'id,inquiry_id,version,expires_at,issued_by,snapshot,snapshot_sha256,quote_pdf,quote_sha256,estimate_revision_id' }),
      rows('pa_contract_tokens', { offer_id: 'eq.' + legacyRecoveryAuthority.offer_id, select: 'offer_id,token_hash,state' }),
      rows('pa_contracts', { inquiry_id: 'eq.' + caseId, select: 'id' }),
      one('pa_estimate_revisions', { id: 'eq.' + legacyRecoveryAuthority.estimate_id, inquiry_id: 'eq.' + caseId, select: 'id,inquiry_id,revision_number,document_id,amount_minor,currency,conditions_snapshot' }),
      one('pa_commercial_documents', { id: 'eq.' + legacyRecoveryAuthority.document_id, inquiry_id: 'eq.' + caseId, select: 'id,inquiry_id,original_filename,mime_type,content,sha256' }),
      one('pa_case_commercial_state', { inquiry_id: 'eq.' + caseId, select: 'current_estimate_revision_id' }),
      mail.getInquiry(caseId, fetchImpl)
    ]);
    const offer = offers.find((item) => item.id === legacyRecoveryAuthority.offer_id) || null;
    let documentBytes;
    let offerQuoteBytes;
    let customerUrl;
    let customerToken;
    try {
      documentBytes = fromBytea(document?.content);
      offerQuoteBytes = fromBytea(offer?.quote_pdf);
      customerUrl = decryptSecret(job?.secret_envelope);
      const parsed = new URL(customerUrl);
      customerToken = parsed.hash.slice(1);
    } catch {
      legacyRecoveryBlocked('customer_url_or_document_invalid');
    }
    let expectedOrigin;
    try { expectedOrigin = new URL(String(process.env.PA_PUBLIC_ORIGIN || 'https://ara-tech.cc')).origin; }
    catch { legacyRecoveryBlocked('customer_url_or_document_invalid'); }
    let customerUrlAuthorityMatches = false;
    try {
      const parsed = new URL(customerUrl);
      customerUrlAuthorityMatches = parsed.origin === expectedOrigin && parsed.pathname === '/pa-contract.html' && parsed.search === ''
        && /^[a-f0-9]{64}$/u.test(customerToken);
    } catch {}
    const activeToken = tokens.filter((token) => token.state === 'active')[0] || null;
    const body = String(job?.body_text || '').replace('{{CONFIRMATION_URL}}', customerUrl);
    const content = await gmail.standaloneContentPreview({
      inquiryId: caseId, actorId: actor.id, body, attachments: [], mode: 'confirmation', subjectOverride: job?.subject
    }, fetchImpl);
    let legacyPreview;
    try {
      legacyPreview = gmail.inspectExpiredEmptyStandalonePreview({
        token: job?.reply_binding?.confirmation_token,
        fields: {
          inquiryId: caseId, actorId: actor.id, recipient: content.recipient,
          subject: content.subject, body: content.body
        }
      });
    } catch {
      legacyRecoveryBlocked('legacy_preview_not_exact');
    }
    const eligibility = assertLegacyConfirmationRecovery({
      metadata, job, offers, tokens, contracts, offer, estimate, document, inquiry, state, actorId: actor.id, legacyPreview,
      gmailSentCount,
      customerUrlAuthorityMatches,
      customerUrlTokenHashMatches: Boolean(activeToken && pdf.sha(customerToken) === activeToken.token_hash),
      documentByteSize: documentBytes.length,
      documentComputedSha: pdf.sha(documentBytes),
      offerQuoteByteSize: offerQuoteBytes.length,
      offerQuoteComputedSha: pdf.sha(offerQuoteBytes),
      offerQuoteMatchesDocument: offerQuoteBytes.equals(documentBytes)
    }, legacyRecoveryAuthority);
    return {
      eligibility, body, attachment: {
        filename: document.original_filename, mime_type: document.mime_type, data: documentBytes.toString('base64url')
      },
      attachmentAuthority: {
        document_id: document.id, filename: document.original_filename, mime_type: document.mime_type,
        byte_size: documentBytes.length, sha256: document.sha256
      }
    };
  }

  async function productionE2eRecoveryPreview(input, actor) {
    const caseId = uuid(input.case_id);
    const jobId = uuid(input.job_id);
    const [metadata, job] = await Promise.all([
      productionE2eMetadata(caseId),
      one('pa_commercial_outbox', { id: 'eq.' + jobId, inquiry_id: 'eq.' + caseId, select: '*' })
    ]);
    if (caseId !== legacyRecoveryAuthority.case_id || jobId !== legacyRecoveryAuthority.outbox_id
      || !metadata || metadata.state !== 'active' || !job || job.job_kind !== 'confirmation'
      || job.aggregate_id !== legacyRecoveryAuthority.offer_id
      || emailAddress(metadata.allowed_recipient) !== 'tonokun@gmail.com'
      || emailAddress(job.recipient) !== 'tonokun@gmail.com'
      || job.reply_binding?.delivery_mode !== 'standalone_production_e2e') throw Error('invalid_production_e2e_test');
    const [offer, token, estimate] = await Promise.all([
      one('pa_contract_offers', { id: 'eq.' + job.aggregate_id, inquiry_id: 'eq.' + caseId, select: 'id,version,estimate_revision_id,snapshot' }),
      one('pa_contract_tokens', { offer_id: 'eq.' + job.aggregate_id, select: 'state' }),
      one('pa_estimate_revisions', { id: 'eq.' + metadata.test_estimate_id, inquiry_id: 'eq.' + caseId, select: 'id,revision_number,amount_minor,currency' })
    ]);
    if (!offer || Number(offer.version) !== 1 || token?.state !== 'active' || !estimate
      || offer.estimate_revision_id !== estimate.id || Number(estimate.revision_number) !== 2
      || Number(estimate.amount_minor) !== 198550 || estimate.currency !== 'JPY') throw Error('invalid_production_e2e_test');
    const evidence = await gmail.probeStandaloneDelivery({ jobId, recipient: job.recipient, subject: job.subject }, fetchImpl);
    const deliveryState = job.delivery_state || ({ failed: 'failed_before_provider', unknown: 'unknown_after_provider_start', sent: 'sent' }[job.state] || job.state);
    if (job.state === 'sent' && evidence.match_count !== 1) throw Error('production_e2e_delivery_mismatch');
    if (evidence.match_count === 1 && job.state === 'sent'
      && (job.provider_message_id !== evidence.gmail_message_id || job.provider_thread_id !== evidence.gmail_thread_id)) {
      throw Error('production_e2e_delivery_mismatch');
    }
    const canSend = evidence.match_count === 0 && deliveryState === 'failed_before_provider';
    if (canSend) await legacyConfirmationRecoveryEvidence(caseId, jobId, actor, evidence.match_count);
    return {
      case_id: caseId, job_id: jobId, offer_id: offer.id, confirmation_version: Number(offer.version),
      recipient: job.recipient, subject: job.subject, event_name: '2026龍姫湖まつり',
      estimate_revision_number: Number(estimate.revision_number), amount_minor: Number(estimate.amount_minor), currency: estimate.currency,
      state: job.state, delivery_state: deliveryState, attempt_count: Number(job.attempt_count),
      failure_phase: job.failure_phase || null, failure_code: job.failure_code || job.last_error_code || null,
      safe_error_message: job.safe_error_message || null, deterministic_message_id: gmail.productionE2eMessageId(jobId),
      provider_match_count: evidence.match_count, provider_message_id: evidence.gmail_message_id || null,
      provider_thread_id: evidence.gmail_thread_id || null, sent_at: evidence.sent_at || null,
      can_send_same_confirmation: canSend,
      will_send: canSend
    };
  }

  async function recoverProductionE2eDelivery(input, actor) {
    const preview = await productionE2eRecoveryPreview(input, actor);
    if (preview.provider_match_count === 1) {
      const result = await rpc('pa_production_e2e_reconcile_delivery', {
        p_actor: actor.id, p_case: preview.case_id, p_job: preview.job_id,
        p_message: preview.provider_message_id, p_thread: preview.provider_thread_id, p_sent_at: preview.sent_at
      });
      await gmail.manualLink({
        inquiryId: preview.case_id, gmailThreadId: preview.provider_thread_id,
        conversationRole: 'primary_conversation', actorId: actor.id
      }, fetchImpl);
      return { ...result, send_performed: false, provider_match_count: 1, deterministic_message_id: preview.deterministic_message_id };
    }
    if (!preview.can_send_same_confirmation) throw Error('production_e2e_recovery_blocked');
    const prepared = await legacyConfirmationRecoveryEvidence(preview.case_id, preview.job_id, actor, preview.provider_match_count);
    const freshPreview = await gmail.standalonePreview({
      inquiryId: preview.case_id, actorId: actor.id, body: prepared.body, attachments: [prepared.attachment],
      attachmentAuthority: prepared.attachmentAuthority, mode: 'confirmation', subjectOverride: preview.subject
    }, fetchImpl);
    if (freshPreview.attachments.length !== 1 || freshPreview.recipient !== legacyRecoveryAuthority.recipient) {
      throw Error('production_e2e_recovery_blocked');
    }
    const result = await dispatch({ job_id: preview.job_id }, actor, {
      legacyRecoveryAuthorization: {
        job_id: preview.job_id, confirmation_token: freshPreview.confirmation_token,
        attachment_authority: prepared.attachmentAuthority
      }
    });
    return {
      ...result, send_performed: true, provider_match_count: 0,
      deterministic_message_id: preview.deterministic_message_id,
      compatibility_recovery: {
        design: 'strict_legacy_eligibility_plus_fresh_ephemeral_preview_auth',
        legacy_preview_used_for_send: false, fresh_preview_regenerated: true,
        fresh_attachment_count: 1, reasons: [...prepared.eligibility.reasons, 'fresh_preview_regenerated']
      }
    };
  }

  const archiveProductionE2eCase = (input, actor) => rpc('pa_production_e2e_archive_case', {
    p_actor: actor.id, p_case: uuid(input.case_id), p_reason: text(input.reason, 2000)
  });

  return {
    snapshot, deskSummaries, deskCase, document, archivedConfirmation, readSentCommercial, paymentBasisSnapshot, registerInvoiceBasis, confirmationDraftPreview, confirmationDraftAuditPreview, confirmationDraftDocument, confirmationDraftReceipt, estimateAmountPreview, estimateDraftPreview, queueEstimateDraftAndSend, invoiceDraftPreview, queueInvoiceDraftAndSend, issueDraftConfirmation, issueDraftConfirmationAndSend, confirmationPreview, confirmationReceiptPreview, confirmationSendPreview, confirmationSendReceiptPreview, issueEstimate, beginRevision, issueConfirmation, issueDirectConfirmationAndSend, replaceConfirmation, createBilling, applyBillingChange, recordRefund, recordCancellationSettlement, dispatch,
    selectPaymentBasis:(input,actor)=>rpc('paui133_select_payment_basis',{p_actor:actor.id,p_case:uuid(input.case_id),p_expected_revision:integer(input.expected_revision),p_operation:uuid(input.operation_id),p_source_kind:text(input.source_kind,20),p_source_id:uuid(input.source_id),p_expected_document:uuid(input.document_id),p_expected_amount:integer(input.amount_minor,1),p_carry_confirmation:input.carry_confirmation===true}),
    confirmPaymentBasis:(input,actor)=>rpc('paui133_confirm_payment',{p_actor:actor.id,p_case:uuid(input.case_id),p_expected_revision:integer(input.expected_revision),p_operation:uuid(input.operation_id),p_method:text(input.method,20),p_payment_date:text(input.payment_date,10,true)||null,p_review_reason:text(input.review_reason,2000,true)||null}),
    cancelPaymentConfirmation:(input,actor)=>rpc('paui133_cancel_payment_confirmation',{p_actor:actor.id,p_case:uuid(input.case_id),p_expected_revision:integer(input.expected_revision),p_operation:uuid(input.operation_id),p_reason:text(input.reason,2000)}),
    changeInvoiceDates:(input,actor)=>rpc('paui134_change_invoice_dates',{p_actor:actor.id,p_case:uuid(input.case_id),p_invoice:uuid(input.invoice_id),p_expected_revision:integer(input.expected_revision),p_operation:uuid(input.operation_id),p_due_date:text(input.due_date,10,true)||null,p_planned_date:text(input.customer_planned_payment_on,10,true)||null,p_reason:text(input.reason,2000),p_evidence:text(input.evidence,2000)}),
    closeBusinessCase:(input,actor)=>rpc('paui133_close_business_case',{p_actor:actor.id,p_case:uuid(input.case_id),p_expected_revision:integer(input.expected_revision),p_operation:uuid(input.operation_id),p_business_outcome:text(input.business_outcome,20),p_no_payment_reason:text(input.no_payment_reason,2000,true)||null}),
    changeBillingPaymentDates: (input, actor) => rpc('paui114_change_billing_payment_dates', {
      p_actor:actor.id, p_case:uuid(input.case_id), p_billing:uuid(input.billing_id),
      p_expected_revision:integer(input.expected_revision,0), p_operation:uuid(input.operation_id),
      p_due:text(input.due_date,10,true)||null, p_planned:text(input.customer_planned_payment_on,10,true)||null,
      p_reason:text(input.reason,2000), p_evidence:text(input.evidence,2000)
    }),
    recoveryCandidates, recoveryPreview, recoverEstimate, correctEstimate, remindConfirmation, createChangeProposal, recordChangeAgreement, composerPreview,
    createProductionE2eClone, armProductionE2eFailpoint, reconcileProductionE2eUnknown,
    productionE2eRecoveryPreview, recoverProductionE2eDelivery, archiveProductionE2eCase,
    revoke: (input, actor) => rpc('pa_v5_revoke_confirmation', { p_actor: actor.id, p_case: uuid(input.case_id), p_offer: uuid(input.offer_id), p_operation: uuid(input.operation_id), p_reason: text(input.reason, 2000) }),
    settle: (input, actor) => rpc('pa_v5_confirm_fulfillment_and_settlement', { p_actor: actor.id, p_case: uuid(input.case_id), p_expected_revision: integer(input.expected_revision), p_operation: uuid(input.operation_id), p_amount_minor: integer(input.amount_minor), p_unresolved: input.unresolved_changes === true, p_evidence: object(input.evidence) }),
    recordPayment: (input, actor) => rpc('pa_v5_record_payment', { p_actor: actor.id, p_case: uuid(input.case_id), p_billing: uuid(input.billing_id), p_operation: uuid(input.operation_id), p_payment_date: text(input.payment_date, 10), p_amount_minor: integer(input.amount_minor, 1), p_method: text(input.payment_method, 30), p_memo: text(input.memo, 5000, true) }),
    recordPrepayment: (input, actor) => rpc('pa_v5_record_prepayment', { p_actor: actor.id, p_case: uuid(input.case_id), p_operation: uuid(input.operation_id), p_payment_date: text(input.payment_date, 10), p_amount_minor: integer(input.amount_minor, 1), p_method: text(input.payment_method, 30), p_memo: text(input.memo, 5000, true) }),
    adjustPayment: (input, actor) => rpc('pa_v5_adjust_payment', { p_actor: actor.id, p_case: uuid(input.case_id), p_billing: input.billing_id ? uuid(input.billing_id) : null, p_payment: uuid(input.payment_id), p_operation: uuid(input.operation_id), p_delta_minor: integer(input.delta_minor, -9999999999, 9999999999), p_reason: text(input.reason, 2000) }),
    close: (input, actor) => rpc('pa_v5_payment_and_close', { p_actor: actor.id, p_case: uuid(input.case_id), p_billing: uuid(input.billing_id), p_expected_revision: integer(input.expected_revision), p_operation: uuid(input.operation_id), p_payment_date: input.payment_date || null, p_new_payment_minor: integer(input.new_payment_minor), p_method: input.payment_method || null, p_memo: text(input.memo, 5000, true) }),
    reopenPaidCase: (input, actor) => rpc('paui114_reopen_paid_case', {
      p_actor:actor.id,p_case:uuid(input.case_id),p_billing:uuid(input.billing_id),
      p_expected_revision:integer(input.expected_revision),p_operation:uuid(input.operation_id),p_reason:text(input.reason,2000)
    })
  };
}

module.exports = { createService, SAFE, encryptSecret, decryptSecret, assertLegacyConfirmationRecovery, LEGACY_CONFIRMATION_RECOVERY_AUTHORITY, postgresJsonbText, buildRelatedMaterials, businessAttachment, materialCategory, PRE_ISSUE_PREVIEW_VERSION, CUSTOMER_CONFIRMATION_TEMPLATE_VERSION, RECEIPT_TEMPLATE_VERSION };
