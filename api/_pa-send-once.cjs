const crypto = require('node:crypto');
const { isUuid, supabaseRequest } = require('./_pa-mail.cjs');

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hex = /^[a-f0-9]{64}$/u;
const idPattern = /^[A-Za-z0-9_-]{1,200}$/u;
const unknown = () => ({ state: 'unknown' });
const mailbox = addresses => addresses.map(a => String(a).trim().toLowerCase()).sort();

function envelopeHash({ to, cc, subject, attachments }) {
    const files = attachments.map(a => JSON.stringify([
        String(a.original_filename || a.filename).normalize('NFC'),
        String(a.mime_type).toLowerCase(), Number(a.size)
    ])).sort();
    return hash([mailbox(to), mailbox(cc), String(subject).normalize('NFC'), files]);
}

function mailAttempt({ inquiryId, actorId, outboxId, lookupKey, messageId, preview, attachments, confirmationFingerprint }) {
    if (!isUuid(inquiryId) || !isUuid(actorId) || outboxId && !isUuid(outboxId)
        || lookupKey != null && !hex.test(lookupKey)) throw Error('invalid_mail_attempt');
    const envelope = envelopeHash({ to: [preview.recipient], cc: preview.cc_addresses || [], subject: preview.subject, attachments });
    const thread = preview.gmail_thread_id || null;
    const binding = preview.reply_source_message_id || null;
    const attachmentContent = attachments.map(a => hash([a.filename, a.mime_type, a.data])).sort();
    const key = outboxId
        ? hash(['outbox', outboxId.toLowerCase()])
        : confirmationFingerprint ? lookupKey : hash(['reply', inquiryId.toLowerCase(), thread, binding, envelope, preview.body, attachmentContent]);
    return {
        operation_key: key, inquiry_id: inquiryId, actor_id: actorId, outbox_id: outboxId || null,
        lookup_key: lookupKey || null, rfc_message_id: messageId || '<pa-once-' + key + '@ara-tech.cc>',
        envelope_hash: envelope, thread_id: thread,
        ...(confirmationFingerprint && { confirmation_fingerprint: confirmationFingerprint })
    };
}

async function reserveMailAttempt(row, fetchImpl) {
    if (row.reply_audit_details) {
        const decision = await supabaseRequest('/rest/v1/rpc/paui114_reserve_confirmed_reply', {
            method: 'POST', body: JSON.stringify({ p_attempt:row })
        }, fetchImpl);
        if (decision === 'created') return { created:true, row };
        if (decision === 'existing') return { created:false, row };
        if (decision === 'conflict') throw Error('mail_operation_conflict');
        if (decision === 'unresolved') throw Error('case_reply_unresolved');
        throw Error('mail_outcome_unknown');
    }
    if (row.lookup_key) {
        const bound = await readMailAttempt({ inquiryId: row.inquiry_id, actorId: row.actor_id, lookupKey: row.lookup_key }, fetchImpl);
        if (bound && bound.operation_key !== row.operation_key) throw Error('mail_operation_conflict');
    }
    const rows = await supabaseRequest('/rest/v1/pa_mail_send_attempts?on_conflict=operation_key&select=operation_key', {
        method: 'POST', prefer: 'return=representation,resolution=ignore-duplicates',
        body: JSON.stringify(row)
    }, fetchImpl);
    if (!Array.isArray(rows) || (rows.length && (rows.length !== 1 || rows[0]?.operation_key !== row.operation_key))) {
        throw Error('mail_outcome_unknown');
    }
    if (rows.length === 1) return { created: true, row };
    const existing = await readMailAttempt({ inquiryId: row.inquiry_id, actorId: row.actor_id, operationKey: row.operation_key }, fetchImpl);
    if (!existing) throw Error('mail_operation_conflict');
    return { created: false, row: existing };
}

async function readMailAttempt({ inquiryId, actorId, outboxId, lookupKey, operationKey }, fetchImpl) {
    if (!isUuid(inquiryId) || (outboxId ? !isUuid(outboxId) : !isUuid(actorId) || !hex.test(operationKey || lookupKey || ''))) {
        throw Error('invalid_mail_attempt');
    }
    const q = new URLSearchParams({ inquiry_id: 'eq.' + inquiryId,
        select: 'operation_key,inquiry_id,actor_id,rfc_message_id,envelope_hash,thread_id,started_at', limit: '2' });
    if (outboxId) q.set('outbox_id', 'eq.' + outboxId);
    else {
        q.set('actor_id', 'eq.' + actorId);
        if (operationKey) q.set('operation_key', 'eq.' + operationKey);
        else q.set('lookup_key', 'eq.' + lookupKey);
    }
    const rows = await supabaseRequest('/rest/v1/pa_mail_send_attempts?' + q, {}, fetchImpl);
    return Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
}

async function readMailResult(row, fetchImpl) {
    const query = new URLSearchParams({ operation_key: 'eq.' + row.operation_key,
        select: 'state,gmail_message_id,gmail_thread_id', limit: '2' });
    const rows = await supabaseRequest('/rest/v1/pa_mail_send_results?' + query, {}, fetchImpl);
    const result = rows?.[0];
    if (rows?.length !== 1 || result?.state !== 'sent' || !idPattern.test(result.gmail_message_id || '')
        || !idPattern.test(result.gmail_thread_id || '') || (row.thread_id && result.gmail_thread_id !== row.thread_id)) return null;
    return result;
}

async function recordAcceptedMail(row, ids, fetchImpl) {
    if (!idPattern.test(ids.gmail_message_id || '') || !idPattern.test(ids.gmail_thread_id || '')
        || (row.thread_id && row.thread_id !== ids.gmail_thread_id)) throw Error('mail_outcome_unknown');
    const data = { state: 'sent', gmail_message_id: ids.gmail_message_id, gmail_thread_id: ids.gmail_thread_id };
    await supabaseRequest('/rest/v1/pa_mail_send_results?on_conflict=operation_key&select=operation_key', {
        method: 'POST', prefer: 'return=representation,resolution=ignore-duplicates',
        body: JSON.stringify({ operation_key: row.operation_key, ...data })
    }, fetchImpl);
    const stored = await readMailResult(row, fetchImpl);
    if (!stored || stored.gmail_message_id !== data.gmail_message_id || stored.gmail_thread_id !== data.gmail_thread_id) {
        throw Error('mail_outcome_unknown');
    }
    return stored;
}

async function matchSentAttempt(row, { list, read, normalize, now = Date.now }) {
    if (!row || !/^<pa-(?:once-[a-f0-9]{64}|e2e-[0-9a-f-]{36})@ara-tech\.cc>$/u.test(row.rfc_message_id)) return unknown();
    const start = Date.parse(row.started_at);
    // A late Gmail index is not proof of non-delivery.
    if (!Number.isFinite(start) || now() - start < 60_000) return unknown();
    try {
        const page = await list(row.rfc_message_id.slice(1, -1));
        if (!Array.isArray(page?.messages) || page.messages.length !== 1 || page.nextPageToken) return unknown();
        const id = page.messages[0]?.id;
        if (!idPattern.test(id || '')) return unknown();
        const raw = await read(id);
        const mail = normalize(raw);
        const time = Date.parse(mail.occurred_at);
        if (!raw.labelIds?.includes('SENT') || raw.labelIds.some(label => ['DRAFT', 'TRASH', 'SPAM'].includes(label))
            || mail.direction !== 'outbound' || mail.id !== id || !idPattern.test(mail.thread_id || '')
            || (row.thread_id && mail.thread_id !== row.thread_id)
            || mail.rfc_message_id !== row.rfc_message_id
            || !Number.isFinite(time) || time < start - 120_000 || time > now() + 120_000
            || envelopeHash({ to: mail.to_addresses, cc: mail.cc_addresses, subject: mail.subject,
                attachments: mail.attachments.filter(a => !a.inline) }) !== row.envelope_hash) return unknown();
        return { state: 'sent', gmail_message_id: mail.id, gmail_thread_id: mail.thread_id, sent_at: mail.occurred_at };
    } catch {
        return unknown();
    }
}

module.exports = { mailAttempt, matchSentAttempt, readMailAttempt, readMailResult, recordAcceptedMail, reserveMailAttempt };
