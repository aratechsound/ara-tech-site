const crypto = require("node:crypto");
const { isPaCase, requirePaCase } = require("./_ara-case.cjs");
const {allowsOrderConfirmation}=require("./_pa-contract-paui164.cjs");
const {
    OFFICIAL_EMAIL,
    buildRawMessage,
    buildCustomerHtml,
    cleanBody,
    cleanHeader,
    finalizeContentHearingDelivery,
    getGmailAccessToken,
    getInquiry,
    isUuid,
    mailConfig,
    normalizeReplyAttachments,
    normalizeCustomerBody,
    replyAttachmentsHash,
    safeOriginalFilename,
    supabaseRequest
} = require("./_pa-mail.cjs");
const {
    attachmentContentDisposition,
    originalFilenameFromPart
} = require("./_pa-filename.cjs");
const { detectCandidates } = require("./_pa-portal-candidates.cjs");
const { mailAttempt, matchSentAttempt, readMailAttempt, readMailResult, recordAcceptedMail, reserveMailAttempt } = require("./_pa-send-once.cjs");

const GMAIL_ID = /^[A-Za-z0-9_-]{1,200}$/u;
// Gmail attachment IDs are opaque values.  Their URL-safe-looking examples are
// not an API guarantee, so do not discard otherwise valid MIME metadata merely
// because an ID contains encoding characters such as + or =.  Path separators,
// controls and whitespace remain forbidden; every outbound Gmail path segment is
// still encoded and the ID is rechecked against indexed metadata server-side.
const GMAIL_ATTACHMENT_REFERENCE = /^[^\s\u0000-\u001f\\/]{1,1000}$/u;
const EMAIL = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/u;
const PREVIEW_TTL_MS = 10 * 60 * 1000;
const PRODUCTION_E2E_RECIPIENT = "tonokun@gmail.com";
const PRODUCTION_E2E_MARKER = "[TEST] 2026龍姫湖まつり 正式受注E2E";

const updateDeliveryTrace = (trace, values) => {
    if (trace && typeof trace === "object") Object.assign(trace, values);
};

const validGmailId = (value) => GMAIL_ID.test(String(value || ""));
const validGmailAttachmentReference = (value) => GMAIL_ATTACHMENT_REFERENCE.test(String(value || ""));
const productionE2eMessageId = (jobId) => {
    if (!isUuid(jobId)) throw new Error("invalid_production_e2e_test");
    return `<pa-e2e-${String(jobId).toLowerCase()}@ara-tech.cc>`;
};
const caseReference = (value) => /^PA-\d{8}-\d{5}$/u.test(String(value || ""));
const safeAddress = (value) => String(value || "").trim().match(/<?([^<>\s,;]+@[^<>\s,;]+)>?/u)?.[1] || "";
const addressList = (value) => String(value || "").split(",")
    .map(safeAddress).filter((address) => EMAIL.test(address)).slice(0, 30);
const uniqueAddresses = (values) => values.filter((address, index) => values.findIndex((item) => sameAddress(item, address)) === index);
const replySubject = (value) => {
    const subject = cleanHeader(value, 240);
    if (/^re\s*:/iu.test(subject)) return subject;
    return cleanHeader(`Re: ${subject}`, 240);
};
const replyReferences = (references, messageId) => {
    const identifiers = `${String(references || "")} ${String(messageId || "")}`
        .match(/<[^<>\r\n]{1,998}>/gu) || [];
    const unique = [...new Set(identifiers)];
    while (unique.join(" ").length > 998) unique.shift();
    return unique.join(" ");
};

const gmailJson = async (path, options = {}, fetchImpl = fetch) => {
    const token = await getGmailAccessToken(mailConfig(), fetchImpl);
    if (path !== '/profile') {
        const profileResponse = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/profile', { headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
        if (!profileResponse.ok) throw new Error(`gmail_read_${profileResponse.status}`);
        const profile = await profileResponse.json();
        if (String(profile?.emailAddress || '').toLowerCase() !== OFFICIAL_EMAIL) throw new Error('gmail_mailbox_mismatch');
    }
    const response = await fetchImpl(`https://gmail.googleapis.com/gmail/v1/users/me${path}`, {
        ...options,
        headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            ...(options.headers || {})
        }
    });
    if (!response.ok) throw new Error(`gmail_read_${response.status}`);
    return response.json();
};

// Identity readback: one Gmail GET, no mail/index/rate-limit operations.
// Return an allowlist, never the upstream mailbox counters or credentials.
const mailboxProfile = async (fetchImpl = fetch) => {
    const profile = await gmailJson('/profile', { method: 'GET' }, fetchImpl);
    if (typeof profile?.emailAddress !== 'string' || profile.emailAddress.length > 320
        || !EMAIL.test(profile.emailAddress)) throw new Error('gmail_profile_invalid');
    return { emailAddress: profile.emailAddress,
        matchesOfficialMailbox: profile.emailAddress.toLowerCase() === OFFICIAL_EMAIL };
};

const gmailMessage = (id, fetchImpl) => gmailJson(
    `/messages/${encodeURIComponent(id)}?format=full`, {}, fetchImpl
);
const gmailThread = (id, fetchImpl) => gmailJson(
    `/threads/${encodeURIComponent(id)}?format=full`, {}, fetchImpl
);

const headerMap = (message) => Object.fromEntries(
    (message?.payload?.headers || []).map((header) => [String(header.name || "").toLowerCase(), String(header.value || "")])
);
const decodeBase64Url = (value) => {
    try {
        return Buffer.from(String(value || "").replace(/-/gu, "+").replace(/_/gu, "/"), "base64").toString("utf8");
    } catch {
        return "";
    }
};
const htmlToText = (value) => String(value || "")
    .replace(/<\/(?:p|div|tr|li|br|h[1-6])\s*>/giu, "\n")
    .replace(/<script[\s\S]*?<\/script\s*>/giu, "")
    .replace(/<style[\s\S]*?<\/style\s*>/giu, "")
    .replace(/<[^>]*>/gu, " ")
    .replace(/&nbsp;/giu, " ")
    .replace(/&amp;/giu, "&")
    .replace(/&lt;/giu, "<")
    .replace(/&gt;/giu, ">")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
const safeAttachmentFilename = safeOriginalFilename;
const safeAttachmentMimeType = (value) => {
    const mime = String(value || "").trim().toLowerCase();
    return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(mime) ? mime : "application/octet-stream";
};
const decodeAttachmentData = (value) => {
    const data = String(value || "");
    if (!/^[A-Za-z0-9_-]+={0,2}$/u.test(data)) return null;
    const bytes = Buffer.from(data.replace(/-/gu, "+").replace(/_/gu, "/"), "base64");
    return bytes.length ? bytes : null;
};
const attachmentReference = (part) => String(part?.body?.attachmentId || part?.partId || "");
const MAIL_BODY_PREVIEW_LIMIT = 50_000;
const boundedBodyText = (body) => body.slice(0, MAIL_BODY_PREVIEW_LIMIT).replace(/[\uD800-\uDBFF]$/u, "");
const collectParts = (part, attachments, bodyAllowed = true, missing = new Set()) => {
    if (!part || typeof part !== "object") return { plain: "", html: "" };
    const mime = String(part.mimeType || "").toLowerCase();
    const partHeaders = Object.fromEntries((part.headers || []).map((header) => [String(header.name || "").toLowerCase(), String(header.value || "")]));
    const reference = attachmentReference(part);
    const originalFilename = originalFilenameFromPart(part);
    const contentId = String(partHeaders["content-id"] || "").replace(/[\r\n]/gu, " ").trim().slice(0, 500);
    const contentDisposition = String(partHeaders["content-disposition"] || "").replace(/[\r\n]/gu, " ").trim().slice(0, 500);
    const attached = Boolean(originalFilename) || /^attachment(?:;|$)/iu.test(contentDisposition) || mime === "message/rfc822";
    const inline = /^inline(?:;|$)/iu.test(contentDisposition) || Boolean(contentId);
    if (originalFilename && part.body && validGmailAttachmentReference(reference)
        && (part.body.attachmentId || part.body.data) && !attachments.some((attachment) => attachment.id === reference)) {
        attachments.push({
            id: reference,
            gmail_attachment_id: String(part.body.attachmentId || ""),
            part_id: String(part.partId || ""),
            filename: originalFilename,
            original_filename: originalFilename,
            mime_type: mime || "application/octet-stream",
            size: Number(part.body.size || 0),
            ...(inline ? { inline: true } : {}),
            ...(contentId ? { content_id: contentId } : {}),
            ...(contentDisposition ? { content_disposition: contentDisposition } : {})
        });
    }
    const body = { plain: "", html: "" };
    if(attached)return body;
    if (bodyAllowed && part.body?.data) {
        if (mime === "text/plain") body.plain = decodeBase64Url(part.body.data);
        if (mime === "text/html") body.html = decodeBase64Url(part.body.data);
    }
    if (bodyAllowed && part.body?.attachmentId && !part.body.data && ["text/plain","text/html"].includes(mime)) {
        missing.add(mime);
    }
    const children = part.parts || [];
    const related = mime === "multipart/related";
    const alternative = mime === "multipart/alternative";
    const relatedStart = partHeaders["content-type"]?.match(/;\s*start\s*=\s*"?([^";\s]+)"?/iu)?.[1];
    const rootIndex = relatedStart ? children.findIndex(child => (child.headers || []).some(header =>
        String(header.name).toLowerCase() === "content-id" && String(header.value).trim() === relatedStart)) : 0;
    children.forEach((child,index)=>{
        const useBody = bodyAllowed && (!related || index === rootIndex);
        const childBody = collectParts(child,attachments,useBody,missing);
        for(const format of ["plain","html"]){
            if(!childBody[format])continue;
            body[format] = alternative || !body[format] ? childBody[format] : body[format] + "\n" + childBody[format];
        }
    });
    return body;
};

const attachmentPart = (part, attachmentId) => {
    if (!part || typeof part !== "object") return null;
    // A MIME part can be indexed with its partId when it has inline data, then
    // be returned later by messages.get with an attachmentId as well.  Match
    // either stable identifier after the caller has already verified the ID
    // against that case/message's indexed metadata.
    if (String(part.body?.attachmentId || "") === attachmentId || String(part.partId || "") === attachmentId) return part;
    for (const child of part.parts || []) {
        const found = attachmentPart(child, attachmentId);
        if (found) return found;
    }
    return null;
};

const normalizeMessage = (message) => {
    const headers = headerMap(message);
    const attachments = [];
    const missing = new Set();
    const parts = collectParts(message?.payload, attachments, true, missing);
    const plain = parts.plain || htmlToText(parts.html);
    const from = safeAddress(headers.from);
    const sender = from.toLowerCase();
    const official = OFFICIAL_EMAIL.toLowerCase();
    const timestamp = Number(message?.internalDate || 0);
    const occurredAt = Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp).toISOString() : null;
    return {
        id: String(message?.id || ""),
        thread_id: String(message?.threadId || ""),
        direction: sender === official ? "outbound" : "inbound",
        from_address: from || "unknown@invalid.local",
        to_addresses: addressList(headers.to),
        cc_addresses: addressList(headers.cc),
        reply_to: safeAddress(headers["reply-to"]),
        reply_identity_invalid: !EMAIL.test(from) || ["from", "reply-to"].some((name) => {
            const values = (message?.payload?.headers || []).filter((header) => String(header.name || "").toLowerCase() === name);
            return values.length > 1 || values.some((header) => /[\r\n]/u.test(header.value)
                || addressList(header.value).length !== 1 || !EMAIL.test(safeAddress(header.value)));
        }),
        subject: String(headers.subject || "").replace(/[\r\n]/gu, " ").slice(0, 500),
        occurred_at: occurredAt,
        body_text: boundedBodyText(plain),
        // Gmail remains the message authority.  The client receives the HTML only
        // for its allowlist-based renderer; it must never insert this value directly.
        body_html: boundedBodyText(parts.html),
        has_plain_body: Boolean(parts.plain),
        body_text_truncated: plain.length > MAIL_BODY_PREVIEW_LIMIT || missing.has("text/plain"),
        body_html_truncated: parts.html.length > MAIL_BODY_PREVIEW_LIMIT || missing.has("text/html"),
        attachments,
        rfc_message_id: String(headers["message-id"] || "").trim(),
        references: String(headers.references || "").replace(/[\r\n]/gu, " ").trim().slice(0, 998)
    };
};

const CONVERSATION_ROLES = new Set(["primary_conversation", "secondary_conversation", "system_acknowledgement"]);
const selectRows = (table, query, fetchImpl) => supabaseRequest(`/rest/v1/${table}?${query}`, {}, fetchImpl);
const getLinks = async (inquiryId, fetchImpl) => {
    const query = new URLSearchParams({ inquiry_id: `eq.${inquiryId}`, select: "*", order: "linked_at.asc", limit: "100" });
    const rows = await selectRows("pa_gmail_thread_links", query, fetchImpl);
    return Array.isArray(rows) ? rows : [];
};
const getPrimaryLink = async (inquiryId, fetchImpl) => {
    const links = await getLinks(inquiryId, fetchImpl);
    return links.find((link) => link.conversation_role === "primary_conversation") || null;
};
const managedReplyMetadata = async (inquiryId, fetchImpl) => {
    const query = new URLSearchParams({ inquiry_id: `eq.${inquiryId}`, action: "eq.gmail_case_reply_sent", select: "details", limit: "500" });
    const rows = await selectRows("pa_inquiry_audit", query, fetchImpl);
    const metadata = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
        const messageId = String(row?.details?.gmail_message_id || "");
        const rawFilenames = row?.details?.attachment_filenames;
        if (!validGmailId(messageId)) continue;
        const filenames = Array.isArray(rawFilenames) && rawFilenames.every((filename) => typeof filename === "string" && filename)
            ? rawFilenames.map(safeAttachmentFilename)
            : null;
        metadata.set(messageId, filenames);
    }
    return metadata;
};
const restoreManagedOriginalFilenames = (message, filenames) => {
    if (!Array.isArray(filenames) || filenames.length !== message.attachments.length) return message;
    return {
        ...message,
        attachments: message.attachments.map((attachment, index) => ({
            ...attachment,
            filename: filenames[index],
            original_filename: filenames[index]
        }))
    };
};
const getGlobalThreadLink = async (threadId, fetchImpl) => {
    const query = new URLSearchParams({ gmail_thread_id: `eq.${threadId}`, select: "*", limit: "1" });
    const rows = await selectRows("pa_gmail_thread_links", query, fetchImpl);
    return Array.isArray(rows) ? rows[0] || null : null;
};
const writeRow = (table, values, conflict, fetchImpl, preserveExisting = false) => {
    const query = new URLSearchParams({ on_conflict: conflict, select: "*" });
    return supabaseRequest(`/rest/v1/${table}?${query}`, {
        method: "POST",
        prefer: "return=representation,resolution=" + (preserveExisting ? "ignore-duplicates" : "merge-duplicates"),
        body: JSON.stringify(values)
    }, fetchImpl);
};
// Compare-and-swap prevents a sync and an explicit acknowledgement from
// silently overwriting one another. No client receives service credentials.
const attentionRow = async (inquiryId, fetchImpl) => {
    const rows = await selectRows('pa_case_mail_attention', new URLSearchParams({inquiry_id:`eq.${inquiryId}`,select:'*',limit:'1'}), fetchImpl);
    if (!Array.isArray(rows) || rows.length > 1) throw new Error('mail_attention_unavailable');
    return rows[0] || null;
};
const nextAttentionRevision = row => new Date(Math.max(Date.now(), Date.parse(row?.updated_at || '') + 1 || 0)).toISOString();
const replaceAttention = async (inquiryId, previous, values, fetchImpl) => {
    if (!previous) return writeRow('pa_case_mail_attention', {inquiry_id:inquiryId,...values}, 'inquiry_id', fetchImpl, true);
    const query = new URLSearchParams({inquiry_id:`eq.${inquiryId}`,updated_at:`eq.${previous.updated_at}`,select:'*'});
    return supabaseRequest(`/rest/v1/pa_case_mail_attention?${query}`, {
        method:'PATCH',prefer:'return=representation',body:JSON.stringify(values)
    }, fetchImpl);
};
const markMailHandled = async ({inquiryId, actorId, lastSeenInboundAt, visibleInboundIds}, fetchImpl = fetch) => {
    if (!isUuid(inquiryId) || typeof lastSeenInboundAt !== 'string' || !Number.isFinite(Date.parse(lastSeenInboundAt)) || !Array.isArray(visibleInboundIds) || visibleInboundIds.length > 1000 || visibleInboundIds.some(id => !validGmailId(id)) || new Set(visibleInboundIds).size !== visibleInboundIds.length) throw new Error('invalid_input');
    await getInquiry(inquiryId, fetchImpl);
    const row = await attentionRow(inquiryId, fetchImpl);
    if (!row || row.attention_state !== 'new_customer_reply' || !row.last_seen_inbound_at || Date.parse(row.last_seen_inbound_at) !== Date.parse(lastSeenInboundAt)) throw new Error('mail_attention_changed');
    const indexed = await selectRows('pa_gmail_message_index', new URLSearchParams({inquiry_id:`eq.${inquiryId}`,direction:'eq.inbound',select:'gmail_message_id',limit:'1001'}), fetchImpl);
    if (!Array.isArray(indexed) || indexed.length > 1000 || indexed.length !== visibleInboundIds.length || indexed.some(item => !visibleInboundIds.includes(item.gmail_message_id))) throw new Error('mail_attention_changed');
    const now = nextAttentionRevision(row);
    // The snapshot is written before the state change. If the conditional
    // update loses a race, its unused audit record cannot acknowledge mail.
    const marker = new Date(Date.now() + crypto.randomInt(1000)).toISOString();
    await audit(inquiryId, actorId, 'gmail_attention_snapshot', {handled_at:marker,inbound_ids:visibleInboundIds}, fetchImpl);
    const updated = await replaceAttention(inquiryId, row, {attention_state:'handled',handled_at:marker,updated_at:now}, fetchImpl);
    if (!Array.isArray(updated) || updated.length !== 1) throw new Error('mail_attention_changed');
    await audit(inquiryId, actorId, 'gmail_attention_handled', {}, fetchImpl);
    return {inquiry_id:inquiryId,attention_state:'handled'};
};
const audit = (inquiryId, actorId, action, details, fetchImpl) => supabaseRequest("/rest/v1/pa_inquiry_audit", {
    method: "POST",
    // A minimal PostgREST insert can return 201 with no body. The shared
    // request helper parses successful responses as JSON, so retain a body
    // for this audit-only write instead of converting success to SyntaxError.
    prefer: "return=representation",
    body: JSON.stringify({ inquiry_id: inquiryId, actor_user_id: actorId, action, details })
}, fetchImpl);

const linkThread = async ({ inquiryId, threadId, source, role = "secondary_conversation", actorId, preserveExisting = false }, fetchImpl) => {
    if (!isUuid(inquiryId) || !validGmailId(threadId) || !CONVERSATION_ROLES.has(role)) throw new Error("invalid_gmail_thread");
    const existing = await getGlobalThreadLink(threadId, fetchImpl);
    if (existing && existing.inquiry_id !== inquiryId) throw new Error("ambiguous_thread_link");
    if (existing && preserveExisting) return existing;
    if (role === "primary_conversation") {
        const primary = await getPrimaryLink(inquiryId, fetchImpl);
        if (primary && primary.gmail_thread_id !== threadId) throw new Error("primary_conversation_exists");
    }
    const rows = await writeRow("pa_gmail_thread_links", {
        inquiry_id: inquiryId,
        gmail_thread_id: threadId,
        link_source: source,
        conversation_role: role,
        linked_by: actorId
    }, "inquiry_id,gmail_thread_id", fetchImpl, preserveExisting);
    const inserted = Array.isArray(rows) ? rows[0] : null;
    if (inserted || !preserveExisting) return inserted || null;
    const stored = await getGlobalThreadLink(threadId, fetchImpl);
    if (stored?.inquiry_id !== inquiryId) throw new Error("mail_link_conflict");
    return stored;
};

const deliveryThreadCandidates = async (inquiryId, fetchImpl) => {
    const query = new URLSearchParams({
        inquiry_id: `eq.${inquiryId}`,
        status: "eq.sent",
        select: "gmail_thread_id,gmail_message_id,message_type,sent_at,recipient,subject",
        limit: "100"
    });
    const rows = await selectRows("pa_email_deliveries", query, fetchImpl);
    return Array.isArray(rows) ? rows : [];
};
const equalText = (left, right) => String(left || "").replace(/\s+/gu, " ").trim() === String(right || "").replace(/\s+/gu, " ").trim();
const sameAddress = (left, right) => {
    const a = safeAddress(left), b = safeAddress(right);
    return EMAIL.test(a) && EMAIL.test(b) && a.toLowerCase() === b.toLowerCase();
};
const deliveryMatchesMessage = (delivery, message) => {
    const normalized = normalizeMessage(message);
    const deliveryTime = Date.parse(String(delivery.sent_at || ""));
    const messageTime = Date.parse(String(normalized.occurred_at || ""));
    const closeInTime = !Number.isFinite(deliveryTime) || !Number.isFinite(messageTime)
        || Math.abs(deliveryTime - messageTime) <= 10 * 60 * 1000;
    return normalized.id === String(delivery.gmail_message_id || "")
        && validGmailId(normalized.thread_id)
        && normalized.direction === "outbound"
        && sameAddress(normalized.from_address, OFFICIAL_EMAIL)
        && normalized.to_addresses.some((address) => sameAddress(address, delivery.recipient))
        && equalText(normalized.subject, delivery.subject)
        && closeInTime;
};
const resolveExactDelivery = async (delivery, fetchImpl) => {
    if (!validGmailId(delivery?.gmail_message_id)) return null;
    const message = await gmailMessage(delivery.gmail_message_id, fetchImpl);
    return deliveryMatchesMessage(delivery, message) ? { message, threadId: String(message.threadId) } : null;
};
const exactDelivery = (deliveries, messageType) => {
    const matches = deliveries.filter((delivery) => delivery.message_type === messageType);
    return matches.length === 1 ? matches[0] : null;
};
const replyCaseEnded = inquiry => inquiry.deleted_at ||
    ["closed", "cancelled", "declined", "schedule_unavailable"].includes(inquiry.status);
const replyProgressQuery = inquiryId => new URLSearchParams({
    inquiry_id: `eq.${inquiryId}`, select: "inquiry_id,closed_at", limit: "2"
});
const replyProgressEnded = (progress, inquiryId) => !Array.isArray(progress) || progress.length > 1 ||
    progress.some(row => row.inquiry_id !== inquiryId || row.closed_at);
// Shared authority for the exact, already-sent first follow-up. Reads use
// either the normal mail service or the authenticated workspace projection.
const readIntakeFollowUp = async ({ inquiry, deliveryId, readRows, readMessage }) => {
    const inquiryId = inquiry?.id;
    const customer = String(inquiry?.email || "").trim();
    if (!isUuid(inquiryId) || !isUuid(deliveryId) || inquiry.submission_source !== "public_form"
        || replyCaseEnded(inquiry)
        || !EMAIL.test(customer)) throw new Error("intake_follow_up_not_linkable");
    const [deliveries, progress] = await Promise.all([
        readRows("pa_email_deliveries", new URLSearchParams({
            inquiry_id: `eq.${inquiryId}`, message_type: "eq.content_hearing_follow_up", status: "eq.sent", limit: "2",
            select: "id,inquiry_id,recipient,subject,sent_at,gmail_message_id,gmail_thread_id,error_summary,message_type,status,attachment_manifest,attachment_readback_state"
        })),
        readRows("pa_case_progress", replyProgressQuery(inquiryId))
    ]);
    const delivery = deliveries?.[0];
    if (deliveries?.length !== 1 || delivery?.id !== deliveryId || delivery.inquiry_id !== inquiryId
        || delivery.message_type!=="content_hearing_follow_up" || delivery.status!=="sent"
        || delivery.error_summary || !sameAddress(delivery.recipient, customer) || !delivery.subject?.trim()
        || !validGmailId(delivery.gmail_message_id) || !validGmailId(delivery.gmail_thread_id)
        || !Number.isFinite(Date.parse(delivery.sent_at)) || replyProgressEnded(progress, inquiryId)) {
        throw new Error("intake_follow_up_not_linkable");
    }
    const raw = await readMessage(delivery.gmail_message_id);
    const internalDate = Number(raw?.internalDate);
    if (raw?.threadId !== delivery.gmail_thread_id || !Array.isArray(raw.labelIds) || !raw.labelIds.includes("SENT")
        || raw.labelIds.some(label => ["DRAFT", "TRASH", "SPAM"].includes(label))
        || !Number.isFinite(internalDate) || internalDate <= 0 || !deliveryMatchesMessage(delivery, raw)) {
        throw new Error("intake_follow_up_not_linkable");
    }
    const source = normalizeMessage(raw);
    if (!Number.isFinite(Date.parse(source.occurred_at)) || source.to_addresses.length !== 1 || source.cc_addresses.length !== 0
        || !sameAddress(guardReplySource(inquiry, source), customer)) throw new Error("intake_follow_up_not_linkable");

    const [owners, primaries, indexes] = await Promise.all([
        readRows("pa_gmail_thread_links", new URLSearchParams({gmail_thread_id:`eq.${source.thread_id}`,select:"*",limit:"2"})),
        readRows("pa_gmail_thread_links", new URLSearchParams({inquiry_id:`eq.${inquiryId}`,conversation_role:"eq.primary_conversation",select:"inquiry_id,gmail_thread_id",limit:"2"})),
        readRows("pa_gmail_message_index", new URLSearchParams({gmail_message_id:`eq.${source.id}`,select:"inquiry_id,gmail_message_id,gmail_thread_id",limit:"2"}))
    ]);
    if (!Array.isArray(owners) || owners.length > 1 || owners.some(row=>row.inquiry_id!==inquiryId||row.gmail_thread_id!==source.thread_id)) {
        throw new Error("ambiguous_thread_link");
    }
    if (!Array.isArray(primaries) || primaries.length > 1 ||
        primaries.some(row=>row.inquiry_id!==inquiryId||(!owners.length&&row.gmail_thread_id!==source.thread_id))) {
        throw new Error("primary_conversation_exists");
    }
    // The exact delivery can establish the original sent message before its
    // first index refresh. A conflicting global index can never be repaired here.
    if (!Array.isArray(indexes) || indexes.length > 1 ||
        indexes.some(row=>row.inquiry_id!==inquiryId||row.gmail_message_id!==source.id||row.gmail_thread_id!==source.thread_id)) {
        throw new Error("reply_attribution_conflict");
    }
    const authorityHash = crypto.createHash("sha256").update(JSON.stringify([delivery.id,delivery.sent_at,
        delivery.subject,customer.toLowerCase(),replySourceHash(source)])).digest("hex");
    return { delivery, source, link: owners[0] || null, authorityHash };
};
const intakeFollowUpProof = ({inquiry, deliveryId, readMessage}, fetchImpl) => readIntakeFollowUp({
    inquiry, deliveryId, readRows:(table,query)=>selectRows(table,query,fetchImpl),
    readMessage:readMessage || (messageId=>gmailMessage(messageId,fetchImpl))
});
const bindIntakeFollowUp = ({ inquiryId, source, actorId }, fetchImpl) => linkThread({
    inquiryId, threadId: source.thread_id, source: "gmail_message_id",
    role: "primary_conversation", actorId, preserveExisting: true
}, fetchImpl);
// The existing Owner action and the final reply use the same verified binding.
const linkIntakeFollowUp = async ({ inquiryId, deliveryId, actorId }, fetchImpl = fetch) => {
    if (![inquiryId, deliveryId, actorId].every(isUuid)) throw new Error("invalid_input");
    const inquiry = await getInquiry(inquiryId,fetchImpl);
    if (inquiry.id !== inquiryId) throw new Error("intake_follow_up_not_linkable");
    const {source} = await intakeFollowUpProof({inquiry,deliveryId},fetchImpl);
    return bindIntakeFollowUp({inquiryId,source,actorId},fetchImpl);
};

const writeIntakeAttachmentReadback = async ({ inquiryId, deliveryId, messageId, threadId, matches }, fetchImpl) => {
    const state = matches ? "verified" : "fetch_failed";
    const query = new URLSearchParams({
        id: `eq.${deliveryId}`, inquiry_id: `eq.${inquiryId}`,
        gmail_message_id: `eq.${messageId}`, gmail_thread_id: `eq.${threadId}`,
        status: "eq.sent", message_type: "eq.content_hearing_follow_up",
        attachment_readback_state: "neq.verified", select: "attachment_readback_state"
    });
    const updated = await supabaseRequest(`/rest/v1/pa_email_deliveries?${query}`, {
        method: "PATCH", prefer: "return=representation", body: JSON.stringify({
            attachment_readback_state: state,
            attachment_matches: matches || null
        })
    }, fetchImpl);
    if (updated?.length === 1 && updated[0].attachment_readback_state === state) return state;
    query.set("attachment_readback_state", "eq.verified");
    const concurrent = await selectRows("pa_email_deliveries", query, fetchImpl);
    if (concurrent?.length === 1 && concurrent[0].attachment_readback_state === "verified") return "verified";
    throw new Error("mail_attachment_readback_unavailable");
};

const reconcileIntakeFollowUp = async ({ inquiryId, deliveryId, actorId }, fetchImpl = fetch) => {
    if (![inquiryId, deliveryId, actorId].every(isUuid)) throw new Error("invalid_input");
    const inquiry = await getInquiry(inquiryId, fetchImpl);
    if (inquiry.id !== inquiryId) throw new Error("intake_follow_up_not_linkable");
    const { source, delivery } = await intakeFollowUpProof({ inquiry, deliveryId }, fetchImpl);
    const link = await bindIntakeFollowUp({ inquiryId, source, actorId }, fetchImpl);
    const manifest = delivery.attachment_manifest;
    const names = Array.isArray(manifest?.files) ? manifest.files.map(file => file.filename) : null;
    const indexed = await indexThread({ inquiry, inquiryId, threadId: source.thread_id,
        managedMetadata: new Map([[source.id, names]]) }, fetchImpl);
    if (!indexed.messages.some(message => message.id === source.id && message.direction === "outbound")) {
        throw new Error("mail_index_pending");
    }
    let attachmentState = delivery.attachment_readback_state;
    if (manifest && attachmentState !== "verified") {
        const binding = { inquiryId, deliveryId, messageId: source.id, threadId: source.thread_id };
        try {
            if (!names || manifest.files.length !== source.attachments.length) throw new Error("mail_attachment_mismatch");
            const matches = await Promise.all(source.attachments.map(async (attachment, index) => {
                const file = manifest.files[index];
                if (attachment.filename !== file.filename || attachment.mime_type !== file.mime_type
                    || attachment.size !== file.size) throw new Error("mail_attachment_mismatch");
                const original = await getAttachmentBinary({ inquiryId, gmailMessageId: source.id,
                    gmailAttachmentId: attachment.id }, fetchImpl);
                if (original.size !== file.size || original.mime_type !== file.mime_type
                    || crypto.createHash("sha256").update(original.bytes).digest("hex") !== file.sha256) {
                    throw new Error("mail_attachment_mismatch");
                }
                return attachment.id;
            }));
            attachmentState = await writeIntakeAttachmentReadback({ ...binding, matches }, fetchImpl);
        } catch {
            attachmentState = await writeIntakeAttachmentReadback(binding, fetchImpl);
        }
    }
    const caseState = ["new", "new_inquiry", "follow_up_pending"].includes(inquiry.status)
        ? await finalizeContentHearingDelivery({ inquiryId, delivery }, fetchImpl)
        : null;
    return { link, caseState, attachment_readback_state: attachmentState };
};
const fallbackCandidates = async (inquiry, delivery, fetchImpl) => {
    if (!delivery || !caseReference(inquiry.inquiry_number)) return [];
    const search = new URLSearchParams({ q: `"${inquiry.inquiry_number}"`, maxResults: "20" });
    const result = await gmailJson(`/messages?${search}`, {}, fetchImpl);
    const candidates = [];
    for (const row of result.messages || []) {
        if (!validGmailId(row.id)) continue;
        const message = await gmailMessage(row.id, fetchImpl);
        if (deliveryMatchesMessage({ ...delivery, gmail_message_id: row.id }, message)) candidates.push(String(message.threadId));
    }
    return [...new Set(candidates)].filter(validGmailId);
};
const resolveThread = async (inquiry, fetchImpl) => {
    const deliveries = await deliveryThreadCandidates(inquiry.id, fetchImpl);
    let links = await getLinks(inquiry.id, fetchImpl);
    let primary = links.find((link) => link.conversation_role === "primary_conversation") || null;
    const hearing = exactDelivery(deliveries, "content_hearing_follow_up");
    if (!primary && hearing) {
        const exact = await resolveExactDelivery(hearing, fetchImpl);
        if (exact) {
            primary = await linkThread({
                inquiryId: inquiry.id,
                threadId: exact.threadId,
                source: "gmail_message_id",
                role: "primary_conversation"
            }, fetchImpl);
        }
    }
    const receipt = exactDelivery(deliveries, "customer_receipt");
    if (receipt) {
        const exact = await resolveExactDelivery(receipt, fetchImpl);
        if (exact) await linkThread({
            inquiryId: inquiry.id,
            threadId: exact.threadId,
            source: "gmail_message_id",
            role: "system_acknowledgement"
        }, fetchImpl);
    }
    links = await getLinks(inquiry.id, fetchImpl);
    primary = links.find((link) => link.conversation_role === "primary_conversation") || primary;
    if (primary) return { links, primary, candidates: [] };
    const candidates = await fallbackCandidates(inquiry, hearing, fetchImpl);
    // A reference match is an Owner candidate only; exact provider IDs above may bind.
    return { links, primary: null, candidates };
};

// Header/case guard only. No message-ownership schema or inferred body identity.
const guardReplySource = (inquiry, source) => {
    const customer = safeAddress(inquiry.email);
    if (!EMAIL.test(customer) || sameAddress(customer, OFFICIAL_EMAIL) || source.reply_identity_invalid
        || !validGmailId(source.id) || !validGmailId(source.thread_id)
        || !/^<[^<>\r\n]{1,998}>$/u.test(source.rfc_message_id)) throw new Error("reply_target_unavailable");
    const ownerImport = ["gmail_owner_confirmed", "general_public_form"].includes(inquiry.first_form_data?.import_source);
    const recipient = source.direction === "inbound"
        ? safeAddress(source.reply_to || source.from_address) : customer;
    const relay = /@(?:[^@.]+\.)?formspree\.io$/iu.test(source.from_address);
    if (!EMAIL.test(recipient) || sameAddress(recipient, OFFICIAL_EMAIL)
        || /(?:^|[+._-])(?:no-?reply|notifications?)(?:[+._-]|@)/iu.test(recipient)
        || /@(?:[^@.]+\.)?formspree\.io$/iu.test(recipient)) throw new Error("reply_target_unavailable");
    if (source.direction === "outbound") {
        if (!sameAddress(source.from_address, OFFICIAL_EMAIL)
            || !source.to_addresses.some((address) => sameAddress(address, customer))
            || (source.reply_to && !sameAddress(source.reply_to, OFFICIAL_EMAIL))) throw new Error("reply_target_unavailable");
    } else if (relay) {
        if (inquiry.first_form_data?.import_source !== "gmail_owner_confirmed"
            || inquiry.first_form_data.gmail_message_id !== source.id
            || inquiry.first_form_data.gmail_thread_id !== source.thread_id
            || !sameAddress(source.reply_to, customer)) throw new Error("reply_target_unavailable");
    } else {
        if (source.reply_to && !sameAddress(source.reply_to, source.from_address)) throw new Error("reply_target_unavailable");
        // A normal PA participant may reply with the case customer on To/Cc.
        const participant = isPaCase(inquiry) && [...source.to_addresses, ...source.cc_addresses]
            .some((address) => sameAddress(address, customer));
        if (!sameAddress(recipient, customer) && !participant) throw new Error("reply_target_unavailable");
    }
    if (ownerImport && !sameAddress(recipient, customer)) throw new Error("reply_target_unavailable");
    return recipient;
};
const replySourceHash = (source) => crypto.createHash("sha256").update(JSON.stringify({
    id: source.id, thread: source.thread_id, from: source.from_address, replyTo: source.reply_to,
    to: source.to_addresses, cc: source.cc_addresses, rfc: source.rfc_message_id, references: source.references
})).digest("hex");

const indexThread = async ({ inquiry, inquiryId, threadId, managedMetadata, snapshot, trustedOutboundId, closedCutoff, closedAt, closedCustomers=[] }, fetchImpl) => {
    const thread = snapshot || await gmailThread(threadId, fetchImpl);
    if (closedCutoff && (!Array.isArray(thread.messages) || thread.messages.length > 850)) throw Error('closed_reply_check_unavailable');
    const bounded = !isPaCase(inquiry) || ["gmail_owner_confirmed", "general_public_form"].includes(inquiry.first_form_data?.import_source);
    const messages = (thread.messages || []).filter(raw => !(raw.labelIds || []).some(id => ['DRAFT', 'SPAM', 'TRASH'].includes(id))).map(normalizeMessage).filter((message) => {
        if (!validGmailId(message.id) || message.thread_id !== threadId) return false;
        if (trustedOutboundId && message.id === trustedOutboundId && message.direction === 'outbound') return true;
        if (!bounded) return true;
        try { guardReplySource(inquiry, message); return true; } catch { return false; }
    });
    const previouslyManaged = new Set();
    // Check global ownership before an upsert can overwrite another case.
    for (let offset = 0; offset < messages.length; offset += 100) {
        const ids = new Map(messages.slice(offset, offset + 100).map(message => [message.id, message.thread_id]));
        const rows = await selectRows('pa_gmail_message_index', new URLSearchParams({
            gmail_message_id: `in.(${[...ids.keys()].join(',')})`, select: 'gmail_message_id,gmail_thread_id,inquiry_id,message_source', limit: '101'
        }), fetchImpl);
        if (!Array.isArray(rows) || rows.some(row => !ids.has(row.gmail_message_id) || row.inquiry_id !== inquiryId || row.gmail_thread_id !== ids.get(row.gmail_message_id))) throw new Error('mail_link_conflict');
        for (const row of rows) {
            if (row.message_source === 'pa_case_manager') previouslyManaged.add(row.gmail_message_id);
        }
    }
    for (let index = 0; index < messages.length; index += 1) {
        let message = messages[index];
        const managed = managedMetadata?.has(message.id) || previouslyManaged.has(message.id);
        const source = message.direction === "inbound" ? "gmail_received" : managed ? "pa_case_manager" : "gmail_direct";
        if (source === "pa_case_manager") message = restoreManagedOriginalFilenames(message, managedMetadata.get(message.id));
        messages[index] = message;
        await writeRow("pa_gmail_message_index", {
            gmail_message_id: message.id,
            gmail_thread_id: threadId,
            inquiry_id: inquiryId,
            direction: message.direction,
            message_source: source,
            from_address: message.from_address,
            to_addresses: message.to_addresses,
            cc_addresses: message.cc_addresses,
            subject: message.subject,
            sent_at: message.direction === "outbound" ? message.occurred_at : null,
            received_at: message.direction === "inbound" ? message.occurred_at : null,
            attachment_metadata: message.attachments,
            indexed_at: new Date().toISOString()
        }, "gmail_message_id", fetchImpl);
        message.source = source;
    }
    const indexedIds = new Set(messages.map(message => message.id));
    const closedReplies = closedCutoff ? (thread.messages || []).map(raw => closedCustomers.map(customer => recontactMail(raw, customer, OFFICIAL_EMAIL)).find(Boolean))
        .filter(item => item && Date.parse(item.receivedAt) >= closedCutoff && indexedIds.has(item.id))
        .map(item => ({...item,authenticated:item.authenticated && Date.parse(item.receivedAt)>closedAt})) : [];
    return { messages, closedReplies };
};

const recontactRoles = new Set(['primary_conversation', 'secondary_conversation']);
const recontactRpc = (name, input, fetchImpl) => supabaseRequest('/rest/v1/rpc/paui124_' + name, {
    method: 'POST', body: JSON.stringify(input)
}, fetchImpl);

function recontactMail(raw, customer, trustedMailbox) {
    const labels = raw.labelIds || [];
    if (labels.some(label => ['DRAFT', 'SPAM', 'TRASH', 'SENT'].includes(label))) return null;
    const headers = raw.payload?.headers || [];
    const all = name => headers.filter(h => h.name?.toLowerCase() === name).map(h => String(h.value || ''));
    const one = name => all(name).length === 1 ? all(name)[0] : '';
    const from = one('from');
    if (!from || /[\r\n]/u.test(from) || addressList(from).length !== 1 || !sameAddress(safeAddress(from), customer)
        || sameAddress(customer, trustedMailbox)) return null;
    if (all('auto-submitted').some(value => value.trim().toLowerCase() !== 'no')
        || ['x-autoreply','x-autorespond','x-auto-response','list-id'].some(name => all(name).length)
        || all('return-path').some(value => value.trim() === '<>')
        || all('precedence').some(value => /^(bulk|junk|list|auto_reply)$/iu.test(value.trim()))
        || /multipart\/report|message\/delivery-status/iu.test(raw.payload?.mimeType || '')) return null;
    const fromDomain = customer.trim().toLowerCase().split('@')[1];
    const auth = all('authentication-results')[0] || '';
    const authenticated = /^mx\.google\.com\s*;/iu.test(auth)
        && /(?:^|;)\s*dmarc=pass\b[^;]*\bheader\.from=([^\s;]+)/iu.exec(auth)?.[1]?.toLowerCase() === fromDomain;
    const stamp = Number(raw.internalDate);
    if (!Number.isSafeInteger(stamp) || stamp <= 0 || stamp > Date.now() + 300000) throw new Error('recontact_mail_check_changed');
    return {id:raw.id, threadId:raw.threadId, receivedAt:new Date(stamp).toISOString(), authenticated};
}

async function readRecontactThreads(inquiry, fetchImpl, includeHistory = false) {
    const links = (await getLinks(inquiry.id, fetchImpl)).filter(link =>
        includeHistory ? CONVERSATION_ROLES.has(link.conversation_role) : recontactRoles.has(link.conversation_role));
    if (!links.length || links.length > 30 || links.some(link => link.inquiry_id !== inquiry.id || !validGmailId(link.gmail_thread_id))
        || !EMAIL.test(inquiry.email || '')) throw new Error('recontact_mail_check_changed');
    if (!(await mailboxProfile(fetchImpl)).matchesOfficialMailbox) throw new Error('gmail_mailbox_mismatch');
    const threads = [];
    let messageCount = 0;
    for (const link of links) {
        const thread = await gmailThread(link.gmail_thread_id, fetchImpl);
        if (!Array.isArray(thread.messages) || !thread.messages.length
            || thread.messages.some(m => typeof m.id !== 'string' || !validGmailId(m.id) || m.threadId !== link.gmail_thread_id)
            || new Set(thread.messages.map(m => m.id)).size !== thread.messages.length) throw new Error('recontact_mail_check_changed');
        messageCount += thread.messages.length;
        if (messageCount > 850) throw new Error('recontact_mail_check_changed');
        threads.push({link,thread});
    }
    return threads;
}

async function closeForRecontact({inquiryId, actorId, revision}, fetchImpl = fetch) {
    if (!isUuid(inquiryId) || !Number.isSafeInteger(revision) || revision < 1) throw new Error('invalid_input');
    const inquiry = await getInquiry(inquiryId, fetchImpl);
    if (inquiry.id !== inquiryId || inquiry.revision !== revision) throw new Error('recontact_case_changed');
    const checkedAt = new Date().toISOString();
    const threads = await readRecontactThreads(inquiry, fetchImpl);
    const previous = await attentionRow(inquiryId, fetchImpl);
    const acknowledged = new Set();
    if (previous?.handled_at) {
        const rows = await selectRows('pa_inquiry_audit', new URLSearchParams({
            inquiry_id: `eq.${inquiryId}`, action: 'eq.gmail_attention_snapshot', select:'details', order:'occurred_at.desc', limit:'1000'
        }), fetchImpl);
        for (const row of rows) {
            if (Date.parse(row.details?.handled_at) === Date.parse(previous.handled_at)
                && Array.isArray(row.details.inbound_ids)) for (const id of row.details.inbound_ids) acknowledged.add(id);
        }
    }
    const messages = threads.flatMap(({thread}) => thread.messages);
    const latestOutgoing = messages.filter(m => m.labelIds?.includes('SENT') && sameAddress(safeAddress(headerMap(m).from), OFFICIAL_EMAIL))
        .reduce((last, m) => Math.max(last, Number(m.internalDate) || 0), 0);
    const inbound = messages.map(m => recontactMail(m, inquiry.email, OFFICIAL_EMAIL)).filter(Boolean);
    if (inbound.some(m => Date.parse(m.receivedAt) >= latestOutgoing && !acknowledged.has(m.id))) throw new Error('recontact_new_reply');
    const snapshot = Object.fromEntries(threads.map(({link,thread}) => [link.gmail_thread_id, thread.messages.map(m => m.id)]));
    return recontactRpc('close_for_recontact', {
        p_actor:actorId, p_case:inquiryId, p_revision:revision, p_checked_at:checkedAt, p_snapshot:snapshot
    }, fetchImpl);
}

async function syncRecontactCase(inquiry, actorId, fetchImpl, includeHistory = false) {
    const id = inquiry.id;
    if (!inquiry.recontact_closed_at) return null;
    const records = await selectRows('pa_inquiry_audit', new URLSearchParams({
        inquiry_id:`eq.${id}`, action:'eq.case_closed_for_recontact', occurred_at:`eq.${inquiry.recontact_closed_at}`, select:'details', limit:'2'
    }), fetchImpl);
    const evidence = records?.length === 1 ? records[0].details : null;
    if (evidence?.closed_revision !== inquiry.revision || !evidence.mail_snapshot || !Number.isFinite(Date.parse(evidence.checked_at))) {
        throw new Error('recontact_case_changed');
    }
    const threads = await readRecontactThreads(inquiry, fetchImpl, includeHistory);
    const candidates = [];
    for (const {link,thread} of threads) {
        if (!recontactRoles.has(link.conversation_role)) continue;
        const baseline = Object.hasOwn(evidence.mail_snapshot, link.gmail_thread_id)
            ? evidence.mail_snapshot[link.gmail_thread_id] : null;
        const cutoff = Date.parse(baseline ? evidence.checked_at : inquiry.recontact_closed_at);
        for (const raw of thread.messages) {
            if (baseline?.includes(raw.id)) continue;
            const message = recontactMail(raw, inquiry.email, OFFICIAL_EMAIL);
            if (message?.authenticated && Date.parse(message.receivedAt) >= cutoff) candidates.push({message});
        }
    }
    candidates.sort((a,b) => Date.parse(b.message.receivedAt) - Date.parse(a.message.receivedAt) || b.message.id.localeCompare(a.message.id));
    if (!candidates.length && !includeHistory) return {state:'unchanged'};
    const links = threads.map(t => t.link);
    const managedMetadata = await managedReplyMetadata(id, fetchImpl);
    const indexed = await Promise.all(threads.filter(({link}) => includeHistory || link.gmail_thread_id === candidates[0]?.message.threadId)
        .map(({link,thread}) => indexThread({inquiry,inquiryId:id,threadId:link.gmail_thread_id,managedMetadata,snapshot:thread}, fetchImpl)));
    const messages = indexed.flatMap(result => result.messages);
    if (!candidates.length) return {state:'unchanged',links,messages};
    const {message} = candidates[0];
    const result = await recontactRpc('reopen_from_reply', {
        p_actor:actorId,p_case:id,p_revision:inquiry.revision,p_thread:message.threadId,p_message:message.id,p_received_at:message.receivedAt
    }, fetchImpl);
    return {...result,links,messages};
}

async function syncRecontactCases({caseIds, actorId}, fetchImpl = fetch) {
    if (!Array.isArray(caseIds) || !caseIds.length || caseIds.length > 4 || caseIds.some(id => !isUuid(id))
        || new Set(caseIds).size !== caseIds.length) throw new Error('invalid_input');
    // Each case has its own revision guard and failure result. The existing
    // four-case input limit also bounds concurrent Gmail and database reads.
    const outcomes = await Promise.all(caseIds.map(async id => {
        try {
            const inquiry = await getInquiry(id, fetchImpl);
            if (inquiry.id === id && inquiry.status === 'closed' && (await syncRecontactCase(inquiry, actorId, fetchImpl))?.state === 'reopened') return 'reopened';
            return 'unchanged';
        } catch {
            return 'failed';
        }
    }));
    const reopened = caseIds.filter((_, index) => outcomes[index] === 'reopened');
    const failed = caseIds.filter((_, index) => outcomes[index] === 'failed');
    return {reopened,failed};
}
const recordSync = async ({ inquiryId, actorId, links, messages }, fetchImpl) => {
    const latest = [...messages].sort((a, b) => String(a.occurred_at || "").localeCompare(String(b.occurred_at || ""))).at(-1);
    const latestInbound = [...messages].filter((message) => message.direction === "inbound")
        .sort((a, b) => String(a.occurred_at || "").localeCompare(String(b.occurred_at || ""))).at(-1);
    const derived = latest?.direction === "inbound" ? "new_customer_reply" : messages.length ? "waiting_customer" : "none";
    let attention, saved = false;
    for (let attempt = 0; attempt < 5 && !saved; attempt++) {
        const previous = await attentionRow(inquiryId, fetchImpl);
        const observed = latestInbound?.occurred_at || null;
        const oldTime = Date.parse(previous?.last_seen_inbound_at || '');
        const newTime = Date.parse(observed || '');
        // A delayed sync must never erase a newer indexed inbound message.
        const stale = Number.isFinite(oldTime) && (!Number.isFinite(newTime) || oldTime > newTime);
        attention = stale ? previous.attention_state : derived;
        if (previous?.attention_state === 'handled') {
            const snapshots = await selectRows('pa_inquiry_audit', new URLSearchParams({inquiry_id:`eq.${inquiryId}`,action:'eq.gmail_attention_snapshot',select:'details',order:'occurred_at.desc',limit:'1000'}), fetchImpl);
            const matches = Array.isArray(snapshots) ? snapshots.filter(entry => Number.isFinite(Date.parse(entry?.details?.handled_at || '')) && Date.parse(entry.details.handled_at) === Date.parse(previous.handled_at || '')) : [];
            const ids = matches.length === 1 && Array.isArray(matches[0].details.inbound_ids) ? matches[0].details.inbound_ids : null;
            const indexed = await selectRows('pa_gmail_message_index', new URLSearchParams({inquiry_id:`eq.${inquiryId}`,direction:'eq.inbound',select:'gmail_message_id',limit:'1001'}), fetchImpl);
            if (!ids || !Array.isArray(indexed) || indexed.length > 1000 || indexed.some(row => !ids.includes(row.gmail_message_id))) attention = 'new_customer_reply';
            else if (stale || derived === 'new_customer_reply') attention = 'handled';
        }
        const now = nextAttentionRevision(previous);
        const rows = await replaceAttention(inquiryId, previous, {
            attention_state:attention, last_seen_inbound_at:stale ? previous.last_seen_inbound_at : observed,
            last_synced_at:now,last_sync_error:null,updated_at:now
        }, fetchImpl);
        if (!Array.isArray(rows)) throw new Error('mail_attention_unavailable');
        saved = rows.length === 1;
    }
    if (!saved) throw new Error('mail_attention_changed');
    await audit(inquiryId, actorId, "gmail_threads_synced", {
        gmail_thread_ids: links.map((link) => link.gmail_thread_id),
        message_count: messages.length,
        attention_state: attention
    }, fetchImpl);
    await supabaseRequest('/rest/v1/rpc/paui041_record_linked_sync', {
        method: 'POST', body: JSON.stringify({ p_case: inquiryId, p_actor: actorId,
            p_threads: links.map(link => link.gmail_thread_id), p_messages: messages.map(message => message.id) })
    }, fetchImpl);
    return { attention, synced_at: new Date().toISOString() };
};

const detectCandidatesFailIsolated = ({ inquiryId, actorId, messages }, fetchImpl = fetch, detectImpl = detectCandidates) => detectImpl({
    caseId: inquiryId,
    actorId,
    messages,
    attachmentVariantLoader: getBoundAttachmentVariantBinary
}, fetchImpl)
    .then((result) => ({ status: "complete", ...result }))
    .catch(() => ({ status: "unavailable" }));

const syncCase = async ({ inquiryId, actorId, linkedOnly = false }, fetchImpl = fetch) => {
    const inquiry = await getInquiry(inquiryId, fetchImpl);
    if (inquiry.status === 'closed' && Number.isSafeInteger(inquiry.revision)) {
        const recontact = await syncRecontactCase(inquiry, actorId, fetchImpl, true);
        if (recontact) return {...recontact, linked:true, recontact:true};
    }
    // Automatic desk refresh only imports already-approved links. It never
    // discovers/binds other threads or starts mailbox-wide intake.
    if (linkedOnly && inquiry.id !== inquiryId) throw new Error('mail_link_conflict');
    const existing = linkedOnly ? await getLinks(inquiryId, fetchImpl) : null;
    if (existing && (existing.length > 30 || existing.some(link => link.inquiry_id !== inquiryId))) throw new Error('mail_link_conflict');
    const resolved = existing ? { links: existing, primary: existing.find(link => link.conversation_role === 'primary_conversation') || null, candidates: [] }
        : await resolveThread(inquiry, fetchImpl);
    if (!resolved.links.length) return { linked: false, ambiguous: resolved.candidates.length > 1, candidates: resolved.candidates, messages: [] };
    let closedCutoff = null, closedAt = null, closedCustomers=[];
    if (inquiry.status === 'closed' && isPaCase(inquiry) && !inquiry.recontact_closed_at) {
        const [progress,contracts] = await Promise.all([
            selectRows('pa_case_progress', new URLSearchParams({inquiry_id:`eq.${inquiryId}`,select:'closed_at',limit:'2'}), fetchImpl),
            selectRows('pa_contracts', new URLSearchParams({inquiry_id:`eq.${inquiryId}`,select:'snapshot',limit:'101'}), fetchImpl)
        ]);
        closedAt = Array.isArray(progress) && progress.length === 1 ? Date.parse(progress[0].closed_at || '') : NaN;
        closedCutoff = closedAt-1000;
        if (!Array.isArray(contracts) || contracts.length>100) throw Error('closed_reply_check_unavailable');
        closedCustomers=[...new Set([inquiry.email,...contracts.map(row=>row.snapshot?.recipient)].filter(value=>EMAIL.test(value||'')).map(value=>value.toLowerCase()))];
        if (!Number.isFinite(closedCutoff) || !closedCustomers.length || !(await mailboxProfile(fetchImpl)).matchesOfficialMailbox) throw Error('closed_reply_check_unavailable');
    }
    const managedMetadata = await managedReplyMetadata(inquiryId, fetchImpl);
    const indexed = await Promise.all(resolved.links.map((link) => indexThread({ inquiry, inquiryId, threadId: link.gmail_thread_id, managedMetadata,
        closedCutoff: recontactRoles.has(link.conversation_role) ? closedCutoff : null,closedAt,closedCustomers }, fetchImpl)));
    const messages = [...new Map(indexed.flatMap((result) => result.messages).map((message) => [message.id, message])).values()];
    const closedReplies = [...new Map(indexed.flatMap(result => result.closedReplies || []).map(item => [item.id,item])).values()];
    if (closedReplies.length > 850) throw Error('closed_reply_check_unavailable');
    for (const item of closedReplies) await supabaseRequest('/rest/v1/rpc/paui139_record_closed_reply', {
        method:'POST', body:JSON.stringify({p_actor:actorId,p_case:inquiryId,p_message:item.id,p_received:item.receivedAt,p_verified:item.authenticated})
    }, fetchImpl);
    const portalCandidateDetection = !linkedOnly && isPaCase(inquiry)
        ? await detectCandidatesFailIsolated({ inquiryId, actorId, messages }, fetchImpl)
        : { status: "not_applicable" };
    const summary = await recordSync({ inquiryId, actorId, links: resolved.links, messages }, fetchImpl);
    return {
        linked: Boolean(resolved.primary),
        primary_link: resolved.primary || null,
        links: resolved.links,
        ambiguous: false,
        candidates: [],
        messages,
        portal_candidate_detection: portalCandidateDetection,
        ...summary
    };
};

const resolveClosedReply = async ({inquiryId, actorId, revision}, fetchImpl = fetch) => {
    if (!isUuid(inquiryId) || !Number.isSafeInteger(revision) || revision < 1) throw Error('invalid_input');
    return supabaseRequest('/rest/v1/rpc/paui139_resolve_closed_reply', {
        method:'POST', body:JSON.stringify({p_actor:actorId,p_case:inquiryId,p_revision:revision})
    }, fetchImpl);
};

const getAttachment = async ({ inquiryId, gmailMessageId, gmailAttachmentId, gmailPartId = "" }, fetchImpl = fetch) => {
    if (!isUuid(inquiryId) || !validGmailId(gmailMessageId) || !validGmailAttachmentReference(gmailAttachmentId)) throw new Error("invalid_gmail_attachment");
    const query = new URLSearchParams({ inquiry_id: `eq.${inquiryId}`, gmail_message_id: `eq.${gmailMessageId}`, select: "gmail_message_id,message_source,attachment_metadata", limit: "1" });
    const indexed = await selectRows("pa_gmail_message_index", query, fetchImpl);
    if (!Array.isArray(indexed) || !indexed[0]) throw new Error("gmail_attachment_not_indexed");
    const indexedAttachments = Array.isArray(indexed[0].attachment_metadata) ? indexed[0].attachment_metadata : [];
    const indexedAttachment = indexedAttachments.find((attachment) => String(attachment?.id || "") === gmailAttachmentId)
        || (validGmailAttachmentReference(gmailPartId)
            ? indexedAttachments.find((attachment) => String(attachment?.part_id || "") === gmailPartId)
            : null);
    if (!indexedAttachment) throw new Error("gmail_attachment_not_indexed");
    const indexedReference = String(indexedAttachment.id || "");
    const message = await gmailMessage(gmailMessageId, fetchImpl);
    const part = attachmentPart(message.payload, indexedReference) || (gmailPartId ? attachmentPart(message.payload, gmailPartId) : null);
    // The persisted reference is scoped to this exact case/message before it is
    // used.  Gmail can omit an attachment part from a later full-message read,
    // while its attachment resource remains addressable by the indexed ID.
    // Prefer the freshly-read part (necessary for inline body.data), then fall
    // back only to that already-authorized indexed Gmail attachment ID.
    const attachmentResourceId = String(part?.body?.attachmentId || (!part ? indexedReference : ""));
    if (!part?.body && !attachmentResourceId) throw new Error("gmail_attachment_not_found");
    const payload = attachmentResourceId
        ? await gmailJson(`/messages/${encodeURIComponent(gmailMessageId)}/attachments/${encodeURIComponent(attachmentResourceId)}`, {}, fetchImpl)
        : part.body;
    const data = String(payload?.data || "");
    const bytes = decodeAttachmentData(data);
    const byteLength = bytes?.length || 0;
    if (!bytes || byteLength > 10 * 1024 * 1024) throw new Error("gmail_attachment_unavailable");
    const freshAttachments = normalizeMessage(message).attachments;
    const selectedIndex = freshAttachments.findIndex((attachment) => attachment.id === indexedReference || attachment.part_id === gmailPartId);
    const indexedIndex = indexedAttachments.indexOf(indexedAttachment);
    let filename = originalFilenameFromPart(part)
        || safeAttachmentFilename(indexedAttachment.original_filename || indexedAttachment.filename);
    if (indexed[0].message_source === "pa_case_manager") {
        const managed = await managedReplyMetadata(inquiryId, fetchImpl);
        const originalNames = managed.get(gmailMessageId);
        const filenameIndex = selectedIndex >= 0 ? selectedIndex : indexedIndex;
        if (Array.isArray(originalNames) && filenameIndex >= 0 && filenameIndex < originalNames.length) filename = originalNames[filenameIndex];
    }
    return {
        filename,
        mime_type: safeAttachmentMimeType(part?.mimeType || indexedAttachment.mime_type),
        size: byteLength,
        data
    };
};
const getAttachmentBinary = async (input, fetchImpl = fetch) => {
    const attachment = await getAttachment(input, fetchImpl);
    return {
        filename: attachment.filename,
        mime_type: attachment.mime_type,
        size: attachment.size,
        bytes: decodeAttachmentData(attachment.data)
    };
};
// Internal-only historical alias loader. The reference is supplied from an
// already registered portal row, while case/message membership is rechecked
// before Gmail is contacted. It is used only for bounded hash reconciliation;
// no public route accepts an arbitrary historical attachment ID.
const getBoundAttachmentVariantBinary = async ({ inquiryId, gmailMessageId, gmailAttachmentId }, fetchImpl = fetch) => {
    if (!isUuid(inquiryId) || !validGmailId(gmailMessageId) || !validGmailAttachmentReference(gmailAttachmentId)) throw new Error("invalid_gmail_attachment");
    const messageQuery = new URLSearchParams({ inquiry_id: `eq.${inquiryId}`, gmail_message_id: `eq.${gmailMessageId}`, select: "gmail_message_id,gmail_thread_id", limit: "1" });
    const indexed = await selectRows("pa_gmail_message_index", messageQuery, fetchImpl);
    if (!Array.isArray(indexed) || !indexed[0] || !validGmailId(indexed[0].gmail_thread_id)) throw new Error("gmail_attachment_not_indexed");
    const linkQuery = new URLSearchParams({ inquiry_id: `eq.${inquiryId}`, gmail_thread_id: `eq.${indexed[0].gmail_thread_id}`, select: "id", limit: "1" });
    const links = await selectRows("pa_gmail_thread_links", linkQuery, fetchImpl);
    if (!Array.isArray(links) || !links[0]) throw new Error("gmail_thread_not_linked");
    const payload = await gmailJson(`/messages/${encodeURIComponent(gmailMessageId)}/attachments/${encodeURIComponent(gmailAttachmentId)}`, {}, fetchImpl);
    const bytes = decodeAttachmentData(payload?.data);
    if (!bytes || bytes.length > 10 * 1024 * 1024) throw new Error("gmail_attachment_unavailable");
    return { bytes, size: bytes.length };
};
// Metadata only: Gmail remains the binary authority and is fetched separately
// through getAttachmentBinary after the exact case/message/attachment binding.
const portalDocuments = async ({ inquiryId }, fetchImpl = fetch) => {
    await getInquiry(inquiryId, fetchImpl);
    const query = new URLSearchParams({
        inquiry_id: `eq.${inquiryId}`,
        select: "gmail_message_id,message_source,direction,subject,sent_at,received_at,attachment_metadata",
        order: "indexed_at.desc",
        limit: "100"
    });
    const rows = await selectRows("pa_gmail_message_index", query, fetchImpl);
    return Array.isArray(rows) ? rows : [];
};
const streamAttachmentResponse = async (response, attachment) => {
    const bytes = Buffer.isBuffer(attachment?.bytes) ? attachment.bytes : Buffer.from(attachment?.bytes || "");
    if (!bytes.length) throw new Error("gmail_attachment_unavailable");
    response.statusCode = 200;
    response.setHeader("Content-Type", safeAttachmentMimeType(attachment.mime_type));
    response.setHeader("Content-Disposition", attachmentContentDisposition(attachment.filename));
    response.setHeader("Cache-Control", "private, no-store, max-age=0");
    response.setHeader("X-Content-Type-Options", "nosniff");
    for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
        if (!response.write(bytes.subarray(offset, Math.min(offset + 64 * 1024, bytes.length)))) {
            await new Promise((resolve) => response.once("drain", resolve));
        }
    }
    response.end();
};
const reconcileEstimateSubmission = async ({ inquiryId, gmailMessageId, gmailThreadId, expected, accessToken }, fetchImpl = fetch) => {
    requirePaCase(await getInquiry(inquiryId, fetchImpl));
    if (!isUuid(inquiryId) || !validGmailId(gmailMessageId) || !validGmailId(gmailThreadId)
        || !expected || Array.isArray(expected) || typeof expected !== "object"
        || !["status", "case_updated_at", "progress_updated_at", "estimate_created_on", "sent_at"].every((key) => typeof expected[key] === "string" && expected[key])) {
        throw new Error("invalid_estimate_reconciliation");
    }
    if (!accessToken) throw new Error("not_authorized");
    // Carry the verified caller's JWT into the admin-only transaction. Actor
    // identity, message binding, deduplication, progress and audit are DB-owned.
    try {
        return await supabaseRequest("/rest/v1/rpc/reconcile_pa_estimate_submission", {
            method: "POST",
            headers: { authorization: `Bearer ${accessToken}` },
            body: JSON.stringify({ p_inquiry_id: inquiryId, p_gmail_message_id: gmailMessageId, p_gmail_thread_id: gmailThreadId, p_expected: expected })
        }, fetchImpl);
    } catch (error) {
        if (error.status === 400 || error.status === 409) throw new Error("invalid_estimate_reconciliation");
        if (error.status === 401 || error.status === 403) throw new Error("not_authorized");
        throw error;
    }
};

const manualLink = async ({ inquiryId, gmailThreadId, conversationRole = "secondary_conversation", actorId }, fetchImpl = fetch) => {
    if (!validGmailId(gmailThreadId)) throw new Error("invalid_gmail_thread");
    // An existing Owner link must retain its role, provenance and linked_by.
    // Read-through is a separate operation; duplicate linking never runs sync.
    const existing = await getGlobalThreadLink(gmailThreadId, fetchImpl);
    if (existing && existing.inquiry_id !== inquiryId) throw new Error("ambiguous_thread_link");
    if (existing) return { already_linked: true, links: [existing] };
    await gmailThread(gmailThreadId, fetchImpl);
    const link = await linkThread({ inquiryId, threadId: gmailThreadId, source: "manual", role: conversationRole, actorId }, fetchImpl);
    await audit(inquiryId, actorId, "gmail_thread_linked_manual", { gmail_thread_id: gmailThreadId, link_source: "manual", conversation_role: conversationRole }, fetchImpl);
    return syncCase({ inquiryId, actorId }, fetchImpl);
};

const previewSecret = () => {
    const secret = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
    if (!secret) throw new Error("supabase_not_configured");
    return secret;
};
const EMPTY_REPLY_ATTACHMENTS_HASH = replyAttachmentsHash([]);
const replyPreviewToken = ({ inquiryId, actorId, threadId, replySourceMessageId, replySourceExplicit, replySourceAuthorityHash, recipient, ccAddresses, subject, body, mode, attachmentsHash, attachmentAuthorityHash, expiresAt, operationId }) => {
    const payload = JSON.stringify({ inquiryId, actorId, threadId, replySourceMessageId, replySourceExplicit, replySourceAuthorityHash, recipient, ccAddresses, subject, bodyHash: crypto.createHash("sha256").update(body).digest("hex"), mode, attachmentsHash, attachmentAuthorityHash, expiresAt, operationId });
    const signature = crypto.createHmac("sha256", previewSecret()).update(payload).digest("base64url");
    return Buffer.from(payload).toString("base64url") + "." + signature;
};
const signedPreviewPayload = (token) => {
    try {
        const parts = String(token || "").split(".");
        if (parts.length !== 2 || !parts[0] || !parts[1]) throw new Error("invalid_confirmation");
        const payload = Buffer.from(parts[0], "base64url").toString("utf8");
        const expected = crypto.createHmac("sha256", previewSecret()).update(payload).digest("base64url");
        const actualBytes = Buffer.from(parts[1]);
        const expectedBytes = Buffer.from(expected);
        if (actualBytes.length !== expectedBytes.length || !crypto.timingSafeEqual(actualBytes, expectedBytes)) throw new Error("invalid_confirmation");
        const values = JSON.parse(payload);
        if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("invalid_confirmation");
        return values;
    } catch {
        throw new Error("invalid_confirmation");
    }
};
const verifyPreviewToken = (token, fields) => {
    const values = signedPreviewPayload(token);
    const bodyHash = crypto.createHash("sha256").update(fields.body).digest("hex");
    if ((fields.threadId !== null && typeof values.replySourceExplicit !== "boolean")
        || Date.now() > Number(values.expiresAt) || values.inquiryId !== fields.inquiryId || values.actorId !== fields.actorId
        || values.threadId !== fields.threadId || values.replySourceMessageId !== fields.replySourceMessageId
        || values.recipient !== fields.recipient || JSON.stringify(values.ccAddresses || []) !== JSON.stringify(fields.ccAddresses || [])
        || values.subject !== fields.subject || values.bodyHash !== bodyHash || values.mode !== fields.mode || values.attachmentsHash !== fields.attachmentsHash
        || values.attachmentAuthorityHash !== fields.attachmentAuthorityHash
        || values.replySourceAuthorityHash !== fields.replySourceAuthorityHash || values.operationId !== fields.operationId) {
        throw new Error("invalid_confirmation");
    }
};

// This is evidence inspection for the single guarded compatibility recovery,
// not an alternate send validator. It accepts only an already-expired,
// correctly signed standalone confirmation that was bound to the historical
// empty attachment manifest. The returned value contains no token or body.
const inspectExpiredEmptyStandalonePreview = ({ token, fields, now = Date.now() }) => {
    const values = signedPreviewPayload(token);
    const bodyHash = crypto.createHash("sha256").update(fields.body).digest("hex");
    if (!(Number(values.expiresAt) < Number(now)) || values.inquiryId !== fields.inquiryId || values.actorId !== fields.actorId
        || values.threadId !== null || values.replySourceMessageId !== null
        || values.recipient !== fields.recipient || JSON.stringify(values.ccAddresses || []) !== "[]"
        || values.subject !== fields.subject || values.bodyHash !== bodyHash || values.mode !== "confirmation"
        || values.attachmentsHash !== EMPTY_REPLY_ATTACHMENTS_HASH || values.attachmentAuthorityHash !== undefined) throw new Error("invalid_confirmation");
    return { expired: true, attachment_count: 0, attachments_hash: EMPTY_REPLY_ATTACHMENTS_HASH };
};

const replyMode = (value) => {
    if (value === undefined || value === null || value === "normal") return "normal";
    if (value === "estimate_submission") return "estimate_submission";
    if (value === "invoice") return "invoice";
    if (value === "confirmation") return "confirmation";
    throw new Error("invalid_reply_mode");
};
const standaloneAttachmentAuthorityHash = (authority, attachments) => {
    if (authority === undefined || authority === null) return undefined;
    if (!authority || typeof authority !== "object" || Array.isArray(authority) || attachments.length !== 1
        || !isUuid(authority.document_id) || authority.filename !== attachments[0].filename
        || authority.mime_type !== attachments[0].mime_type || Number(authority.byte_size) !== attachments[0].size
        || !/^[a-f0-9]{64}$/u.test(String(authority.sha256 || ""))
        || crypto.createHash("sha256").update(Buffer.from(attachments[0].data, "base64url")).digest("hex") !== authority.sha256) {
        throw new Error("invalid_confirmation");
    }
    return crypto.createHash("sha256").update(JSON.stringify({
        document_id: authority.document_id, filename: authority.filename, mime_type: authority.mime_type,
        byte_size: Number(authority.byte_size), sha256: authority.sha256
    })).digest("hex");
};
// Read by global message IDs, never by case: a case filter would hide conflicts.
const guardMessageAttributions = async ({ inquiryId, messages, allowMissing = false }, fetchImpl) => {
    const ids = messages.map((message) => message.id);
    if (!ids.length || ids.some((id) => !validGmailId(id)) || new Set(ids).size !== ids.length) throw new Error("reply_attribution_unknown");
    for (let offset = 0; offset < ids.length; offset += 100) {
        const batch = messages.slice(offset, offset + 100);
        const expected = new Map(batch.map((message) => [message.id, message.thread_id]));
        const query = new URLSearchParams({
            gmail_message_id: `in.(${batch.map((message) => message.id).join(",")})`,
            select: "gmail_message_id,gmail_thread_id,inquiry_id", limit: "101"
        });
        let rows;
        try { rows = await selectRows("pa_gmail_message_index", query, fetchImpl); }
        catch { throw new Error("reply_attribution_unavailable"); }
        if (!Array.isArray(rows)) throw new Error("reply_attribution_unknown");
        const seen = new Set();
        for (const row of rows) {
            if (!row || !expected.has(row.gmail_message_id) || !isUuid(row.inquiry_id)
                || !validGmailId(row.gmail_thread_id) || seen.has(row.gmail_message_id)) throw new Error("reply_attribution_unknown");
            if (row.inquiry_id !== inquiryId || row.gmail_thread_id !== expected.get(row.gmail_message_id)) throw new Error("reply_attribution_conflict");
            seen.add(row.gmail_message_id);
        }
        if (!allowMissing && seen.size !== expected.size) throw new Error("reply_attribution_unknown");
    }
};

const resolveReplySource = async ({ inquiry, inquiryId, replySourceMessageId, replySourceThreadId, replySourceDeliveryId }, fetchImpl) => {
    const requestedMessageId = String(replySourceMessageId || "");
    const requestedThreadId = String(replySourceThreadId || "");
    const explicit = Boolean(requestedMessageId || requestedThreadId);
    if (explicit && (!validGmailId(requestedMessageId) || !validGmailId(requestedThreadId))) throw new Error("invalid_reply_source");
    if (replySourceDeliveryId !== undefined) {
        if (!explicit || !isUuid(replySourceDeliveryId)) throw new Error("invalid_reply_source");
        const proof=await intakeFollowUpProof({inquiry,deliveryId:replySourceDeliveryId},fetchImpl);
        if (proof.source.id !== requestedMessageId || proof.source.thread_id !== requestedThreadId) throw new Error("invalid_reply_source");
        return { ...proof, explicit: true };
    }
    let link;
    if (explicit) {
        const links = await getLinks(inquiryId, fetchImpl);
        link = links.find((candidate) => candidate.gmail_thread_id === requestedThreadId);
    } else {
        link = await getPrimaryLink(inquiryId, fetchImpl);
    }
    if (!link || link.inquiry_id !== inquiryId) throw new Error("gmail_thread_not_linked");
    const thread = await gmailThread(link.gmail_thread_id, fetchImpl);
    const messages = (thread.messages || []).map(normalizeMessage);
    // Retain the existing PA composer only for a fully known, consistent thread.
    // COMMON/Owner imports require an explicit source; mixed/UNKNOWN never use latest.
    if (!explicit) {
        if (!isPaCase(inquiry) || ["gmail_owner_confirmed", "general_public_form"].includes(inquiry.first_form_data?.import_source)
            || !messages.length) throw new Error("invalid_reply_source");
        for (const message of messages) {
            if (message.thread_id !== link.gmail_thread_id) throw new Error("invalid_reply_source");
            if (!sameAddress(guardReplySource(inquiry, message), inquiry.email)) throw new Error("invalid_reply_source");
        }
    }
    const source = explicit
        ? messages.find((message) => message.id === requestedMessageId && message.thread_id === requestedThreadId)
        : [...messages].sort((a, b) => String(a.occurred_at || "").localeCompare(String(b.occurred_at || ""))).at(-1);
    if (!source || (explicit && source.direction !== "inbound")) throw new Error("invalid_reply_source");
    guardReplySource(inquiry, source);
    // Explicit selection still needs a known, same-case index; an Owner root
    // anchor is additional evidence, never a bypass for missing/conflicting rows.
    await guardMessageAttributions({ inquiryId, messages: explicit ? [source] : messages }, fetchImpl);
    return { explicit, link, source, authorityHash: replySourceHash(source) };
};
const allowedReplyCc = (source, recipient) => uniqueAddresses([
        source?.from_address, source?.reply_to,
        ...(Array.isArray(source?.to_addresses) ? source.to_addresses : []),
        ...(Array.isArray(source?.cc_addresses) ? source.cc_addresses : [])
    // A quoted whole addr-spec can survive a malformed incoming To header.
    // Do not promote quote-bearing values into outbound CC recipients.
    ].map(safeAddress).filter((address) => EMAIL.test(address) && !address.includes('"')
        && !sameAddress(address, recipient) && !sameAddress(address, OFFICIAL_EMAIL)
        && !/(?:^|[+._-])(?:no-?reply|notifications?)(?:[+._-]|@)|@(?:[^@.]+\.)?formspree\.io$/iu.test(address)));
const replyContextFields = (inquiryId, source, recipient, authorityHash, explicit, delivery) => {
    const cc = allowedReplyCc(source, recipient);
    return { inquiry_id: inquiryId, gmail_thread_id: source.thread_id, reply_source_message_id: source.id,
        reply_source_explicit: explicit, reply_source_authority_hash: authorityHash,
        ...(delivery && {reply_source_delivery_id:delivery.id}),
        from_address: source.from_address, reply_to: source.reply_to, recipient,
        subject: replySubject(source.subject), cc_addresses: cc, allowed_cc: cc };
};
const closedReplyInquiry = async (inquiry,actorId,messageId,fetchImpl) => {
    if (inquiry.status !== 'closed') return inquiry;
    if (!isPaCase(inquiry) || inquiry.deleted_at || inquiry.recontact_closed_at || !isUuid(actorId) || !validGmailId(messageId)) throw Error('reply_case_closed');
    const proof=await supabaseRequest('/rest/v1/rpc/paui139_authorize_closed_reply',{
        method:'POST',body:JSON.stringify({p_actor:actorId,p_case:inquiry.id,p_message:messageId})
    },fetchImpl);
    const address=safeAddress(proof?.from_address);
    if(proof?.inquiry_id!==inquiry.id||proof?.message_id!==messageId||!EMAIL.test(address))throw Error('reply_case_closed');
    return {...inquiry,email:address};
};
// Composer initialization performs reads and never issues a send token.
const replyContext = async ({ inquiryId, actorId, replySourceMessageId, replySourceThreadId, replySourceDeliveryId }, fetchImpl = fetch) => {
    if (!replySourceMessageId || !replySourceThreadId) throw new Error("invalid_reply_source");
    let inquiry = await getInquiry(inquiryId, fetchImpl);
    if (inquiry.id !== inquiryId) throw new Error("invalid_reply_source");
    if(inquiry.status==='closed')inquiry=await closedReplyInquiry(inquiry,actorId,replySourceMessageId,fetchImpl);
    const { source, authorityHash, delivery } = await resolveReplySource({ inquiry, inquiryId, replySourceMessageId, replySourceThreadId, replySourceDeliveryId }, fetchImpl);
    return replyContextFields(inquiryId,source,guardReplySource(inquiry,source),authorityHash,true,delivery);
};
const readIntakeReplyContext = async input => {
    const {source, authorityHash, delivery} = await readIntakeFollowUp(input);
    const {inquiry} = input;
    return replyContextFields(inquiry.id,source,guardReplySource(inquiry,source),authorityHash,true,delivery);
};
const buildReplyPreview = async ({ inquiryId, actorId, body, attachments = [], mode = "normal", ccAddresses, replySourceMessageId, replySourceThreadId, replySourceDeliveryId, subjectOverride, issueConfirmationToken = true, operationProtocol = false }, fetchImpl = fetch) => {
    if (replySourceDeliveryId !== undefined && (mode !== "normal" || subjectOverride != null)) throw new Error("invalid_reply_mode");
    let inquiry = await getInquiry(inquiryId, fetchImpl);
    if (inquiry.id !== inquiryId) throw new Error("invalid_reply_source");
    if(inquiry.status==='closed'){
        if(mode!=='normal'||!operationProtocol||replySourceDeliveryId!==undefined||!replySourceMessageId||!replySourceThreadId)throw Error('reply_case_closed');
        inquiry=await closedReplyInquiry(inquiry,actorId,replySourceMessageId,fetchImpl);
    }
    const { explicit, source, authorityHash, delivery } = await resolveReplySource({ inquiry, inquiryId, replySourceMessageId, replySourceThreadId, replySourceDeliveryId }, fetchImpl);
    const latest = source;
    // A thread may initially contain only our delivery.  In that case reply to
    // its original recipient, still in the same Gmail thread; a customer reply
    // takes precedence once one exists.
    const recipient = guardReplySource(inquiry, source);
    const allowedCc = allowedReplyCc(latest, recipient);
    const requestedCc = ccAddresses === undefined || ccAddresses === null
        ? allowedCc
        : uniqueAddresses((Array.isArray(ccAddresses) ? ccAddresses : String(ccAddresses).split(",")).map(safeAddress).filter(Boolean));
    if (requestedCc.length > 30 || requestedCc.some((address) => !EMAIL.test(address)
        || !allowedCc.some((allowed) => sameAddress(allowed, address)))) throw new Error("invalid_reply_cc");
    const orderMail = mode === 'confirmation' && String(body).split('\n').some(line=>line.startsWith('正式発注のお手続きはこちら：'));
    const subject = subjectOverride==null ? (orderMail ? cleanHeader(require('./_pa-confirmation-draft.cjs').orderSubject(inquiry.event_name),240) : replySubject(source.subject)) : cleanHeader(subjectOverride,240);
    const normalizedBody = normalizeCustomerBody(cleanBody(body));
    const normalizedAttachments = normalizeReplyAttachments(attachments);
    const normalizedMode = replyMode(mode);
    if (normalizedMode !== "normal") requirePaCase(await getInquiry(inquiryId, fetchImpl));
    const attachmentsHash = replyAttachmentsHash(normalizedAttachments);
    const expiresAt = issueConfirmationToken ? Date.now() + PREVIEW_TTL_MS : null;
    const preview = {
        inquiry_id: inquiryId,
        gmail_thread_id: source.thread_id,
        reply_source_explicit: explicit,
        ...(delivery && {reply_source_delivery_id:delivery.id}),
        reply_source_message_id: source.id,
        reply_source_rfc_message_id: source.rfc_message_id,
        reply_source_references: source.references,
        reply_source_authority_hash: authorityHash,
        recipient,
        cc_addresses: requestedCc,
        subject,
        body: normalizedBody,
        html: buildCustomerHtml(normalizedBody),
        mode: normalizedMode,
        attachments: normalizedAttachments.map(({ filename, mime_type, size }) => ({ filename, mime_type, size }))
    };
    if (issueConfirmationToken) {
        const operationId = operationProtocol ? crypto.randomBytes(32).toString("hex") : undefined;
        if (operationId) preview.operation_id = operationId;
        preview.confirmation_token = replyPreviewToken({ inquiryId, actorId, threadId: source.thread_id, replySourceMessageId: source.id, replySourceExplicit: explicit, replySourceAuthorityHash: preview.reply_source_authority_hash, recipient, ccAddresses: requestedCc, subject, body: normalizedBody, mode: normalizedMode, attachmentsHash, expiresAt, operationId });
        preview.expires_at = new Date(expiresAt).toISOString();
    }
    return preview;
};
const replyPreview = (input, fetchImpl = fetch) => buildReplyPreview(input, fetchImpl);
// Read-only rendering path for the formal pre-issue gate. It resolves the same
// Gmail thread, recipient, CC, subject, normalized text and HTML as sendReply,
// but deliberately creates no send confirmation token.
const replyContentPreview = (input, fetchImpl = fetch) => buildReplyPreview({ ...input, issueConfirmationToken: false }, fetchImpl);

const buildStandalonePreview = async ({ inquiryId, actorId, body, attachments = [], attachmentAuthority, mode = "confirmation", subjectOverride, issueConfirmationToken = true }, fetchImpl = fetch) => {
    if (!isUuid(inquiryId) || !isUuid(actorId) || mode !== "confirmation") throw new Error("invalid_production_e2e_test");
    const inquiry = await getInquiry(inquiryId, fetchImpl);
    const recipient = safeAddress(inquiry.email);
    if (!sameAddress(recipient, PRODUCTION_E2E_RECIPIENT)
        || !String(inquiry.internal_memo || "").startsWith(PRODUCTION_E2E_MARKER)) throw new Error("invalid_production_e2e_test");
    const subject = cleanHeader(subjectOverride, 240);
    const normalizedBody = normalizeCustomerBody(cleanBody(body));
    const normalizedAttachments = normalizeReplyAttachments(attachments);
    const attachmentsHash = replyAttachmentsHash(normalizedAttachments);
    const attachmentAuthorityHash = standaloneAttachmentAuthorityHash(attachmentAuthority, normalizedAttachments);
    const expiresAt = issueConfirmationToken ? Date.now() + PREVIEW_TTL_MS : null;
    const preview = {
        inquiry_id: inquiryId,
        gmail_thread_id: null,
        reply_source_explicit: false,
        reply_source_message_id: null,
        reply_source_rfc_message_id: null,
        reply_source_references: null,
        recipient,
        cc_addresses: [],
        subject,
        body: normalizedBody,
        html: buildCustomerHtml(normalizedBody),
        mode,
        delivery_mode: "standalone_production_e2e",
        attachments: normalizedAttachments.map(({ filename, mime_type, size }) => ({ filename, mime_type, size }))
    };
    if (issueConfirmationToken) {
        preview.confirmation_token = replyPreviewToken({ inquiryId, actorId, threadId: null, replySourceMessageId: null, recipient, ccAddresses: [], subject, body: normalizedBody, mode, attachmentsHash, attachmentAuthorityHash, expiresAt });
        preview.expires_at = new Date(expiresAt).toISOString();
    }
    return preview;
};
const standalonePreview = (input, fetchImpl = fetch) => buildStandalonePreview(input, fetchImpl);
const standaloneContentPreview = (input, fetchImpl = fetch) => buildStandalonePreview({ ...input, issueConfirmationToken: false }, fetchImpl);

const sendStandalone = async ({ inquiryId, actorId, body, attachments = [], attachmentAuthority, confirmationToken, subjectOverride, jobId, deliveryTrace }, fetchImpl = fetch) => {
    updateDeliveryTrace(deliveryTrace, { phase: "preview_validation" });
    const normalizedAttachments = normalizeReplyAttachments(attachments);
    const preview = await standalonePreview({ inquiryId, actorId, body, attachments: normalizedAttachments, attachmentAuthority, mode: "confirmation", subjectOverride }, fetchImpl);
    verifyPreviewToken(confirmationToken, {
        inquiryId, actorId, threadId: null, replySourceMessageId: null,
        recipient: preview.recipient, ccAddresses: [], subject: preview.subject,
        body: preview.body, mode: "confirmation", attachmentsHash: replyAttachmentsHash(normalizedAttachments),
        attachmentAuthorityHash: standaloneAttachmentAuthorityHash(attachmentAuthority, normalizedAttachments)
    });
    updateDeliveryTrace(deliveryTrace, { phase: "gmail_oauth" });
    const config = mailConfig();
    const token = await getGmailAccessToken(config, fetchImpl);
    const messageId = productionE2eMessageId(jobId);
    updateDeliveryTrace(deliveryTrace, { phase: "gmail_api_request", provider_request_started: true });
    const response = await fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
            raw: buildRawMessage({
                to: preview.recipient, subject: preview.subject, body: preview.body,
                messageType: "customer_receipt", attachments: normalizedAttachments,
                messageId, config
            })
        })
    });
    updateDeliveryTrace(deliveryTrace, { phase: "gmail_api_response", provider_response_received: true, provider_http_status: response.status });
    if (!response.ok) throw new Error(`gmail_send_${response.status}`);
    const sent = await response.json();
    updateDeliveryTrace(deliveryTrace, { phase: "gmail_response_validation" });
    if (!validGmailId(sent?.id) || !validGmailId(sent?.threadId)) throw new Error("gmail_send_invalid");
    return { gmail_message_id: sent.id, gmail_thread_id: sent.threadId, production_e2e_standalone: true, rfc_message_id: messageId };
};

// New commercial threads use the separately approved outbox as their authority.
// The caller must claim and revalidate that outbox before invoking this helper.
const sendNewCommercial = async ({ inquiryId, actorId, recipient, subject, body, attachments, jobId, deliveryTrace, allowCancelledInvoice = false, allowOrderCase = false }, fetchImpl = fetch) => {
    if (!isUuid(inquiryId) || !isUuid(actorId) || !isUuid(jobId)) throw new Error('invalid_confirmation');
    const inquiry = await getInquiry(inquiryId, fetchImpl);
    if(!allowOrderCase||!allowsOrderConfirmation(inquiry))requirePaCase(inquiry);
    if (inquiry.id !== inquiryId || (replyCaseEnded(inquiry) && !(allowCancelledInvoice && inquiry.status==='cancelled' && !inquiry.deleted_at))) throw new Error('reply_case_closed');
    const normalizedAttachments = normalizeReplyAttachments(attachments);
    const config = mailConfig();
    updateDeliveryTrace(deliveryTrace, { phase: 'gmail_oauth' });
    const token = await getGmailAccessToken(config, fetchImpl);
    const messageId = `<pa-once-${crypto.createHash('sha256').update(`paui132:${jobId}`).digest('hex')}@ara-tech.cc>`;
    const raw = buildRawMessage({to:recipient,subject,body,messageType:'customer_receipt',attachments:normalizedAttachments,messageId,config});
    updateDeliveryTrace(deliveryTrace, { phase:'gmail_api_request',provider_request_started:true });
    const response = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json',accept:'application/json'},
        body:JSON.stringify({raw})
    });
    updateDeliveryTrace(deliveryTrace,{phase:'gmail_api_response',provider_response_received:true,provider_http_status:response.status});
    if (!response.ok) throw new Error(`gmail_send_${response.status}`);
    const sent = await response.json();
    updateDeliveryTrace(deliveryTrace,{phase:'gmail_response_validation'});
    if (!validGmailId(sent?.id) || !validGmailId(sent?.threadId)) throw new Error('gmail_send_invalid');
    return {gmail_message_id:sent.id,gmail_thread_id:sent.threadId,rfc_message_id:messageId,commercial_new_message:true};
};

const verifyNewCommercialDelivery = async ({inquiryId,actorId,recipient,subject,body,attachments,jobId,messageId,threadId,allowOrderCase=false}, fetchImpl = fetch) => {
    if (![inquiryId,actorId,jobId].every(isUuid) || !validGmailId(messageId) || !validGmailId(threadId)) throw Error('invalid_confirmation');
    const inquiry = await getInquiry(inquiryId,fetchImpl);
    if(!allowOrderCase||!allowsOrderConfirmation(inquiry))requirePaCase(inquiry);
    const raw = await gmailMessage(messageId,fetchImpl), message = normalizeMessage(raw);
    const expectedRfc = `<pa-once-${crypto.createHash('sha256').update(`paui132:${jobId}`).digest('hex')}@ara-tech.cc>`;
    const expectedAttachments = normalizeReplyAttachments(attachments);
    if (message.id !== messageId || message.thread_id !== threadId || message.direction !== 'outbound'
        || message.rfc_message_id.toLowerCase() !== expectedRfc || message.subject !== cleanHeader(subject,240)
        || message.to_addresses.length !== 1 || !sameAddress(message.to_addresses[0],recipient)
        || message.body_text_truncated || message.body_text.replace(/\r\n?/gu,'\n').trim() !== normalizeCustomerBody(body).replace(/\r\n?/gu,'\n').trim()
        || message.attachments.length !== expectedAttachments.length) throw Error('mail_index_pending');
    for (let index=0; index<expectedAttachments.length; index++) {
        const actual = message.attachments[index], expected = expectedAttachments[index];
        const part = attachmentPart(raw.payload,actual.id);
        if (!part || safeAttachmentMimeType(part.mimeType) !== expected.mime_type) throw Error('mail_index_pending');
        const encoded = part.body?.data || (part.body?.attachmentId && (await gmailJson(`/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(part.body.attachmentId)}`,{},fetchImpl)).data);
        if (!encoded || !Buffer.from(encoded,'base64url').equals(Buffer.from(expected.data,'base64url'))) throw Error('mail_index_pending');
    }
    return {inquiry,raw,message,expectedAttachments};
};

// Only the confirmed outbox projects a thread. Reading its delivery never inserts a link.
const projectNewCommercialDelivery = async (input, fetchImpl = fetch) => {
    const {inquiryId,threadId,actorId,messageId}=input;
    const {inquiry,raw,expectedAttachments}=await verifyNewCommercialDelivery(input,fetchImpl);
    await linkThread({inquiryId,threadId,source:'gmail_message_id',role:'secondary_conversation',actorId,preserveExisting:true},fetchImpl);
    const indexed = await indexThread({inquiry,inquiryId,threadId,snapshot:{messages:[raw]},
        managedMetadata:new Map([[messageId,expectedAttachments.map(file=>file.filename)]]),trustedOutboundId:messageId},fetchImpl);
    if (!indexed.messages.some(item=>item.id===messageId && item.direction==='outbound')) throw Error('mail_index_pending');
    return {readback_pending:false};
};

const probeStandaloneDelivery = async ({ jobId, recipient, subject }, fetchImpl = fetch) => {
    if (!sameAddress(recipient, PRODUCTION_E2E_RECIPIENT)) throw new Error("invalid_production_e2e_test");
    const rfcMessageId = productionE2eMessageId(jobId);
    const queryMessageId = rfcMessageId.slice(1, -1);
    const query = new URLSearchParams({ q: `in:sent to:${PRODUCTION_E2E_RECIPIENT} rfc822msgid:${queryMessageId}`, maxResults: "10", includeSpamTrash: "false" });
    const result = await gmailJson(`/messages?${query}`, {}, fetchImpl);
    const messages = Array.isArray(result?.messages) ? result.messages : [];
    if (messages.length > 1) throw new Error("production_e2e_duplicate_delivery");
    if (!messages.length) return { rfc_message_id: rfcMessageId, match_count: 0 };
    const raw = await gmailMessage(messages[0].id, fetchImpl);
    const normalized = normalizeMessage(raw);
    const headers = headerMap(raw);
    if (!validGmailId(normalized.id) || !validGmailId(normalized.thread_id)
        || normalized.direction !== "outbound"
        || !normalized.to_addresses.some((address) => sameAddress(address, PRODUCTION_E2E_RECIPIENT))
        || normalized.subject !== cleanHeader(subject, 240)
        || String(headers["message-id"] || "").trim().toLowerCase() !== rfcMessageId.toLowerCase()) {
        throw new Error("production_e2e_delivery_mismatch");
    }
    return { gmail_message_id: normalized.id, gmail_thread_id: normalized.thread_id, sent_at: normalized.occurred_at, rfc_message_id: rfcMessageId, match_count: 1 };
};
const findStandaloneDelivery = async (input, fetchImpl = fetch) => {
    const evidence = await probeStandaloneDelivery(input, fetchImpl);
    if (evidence.match_count !== 1) throw new Error("production_e2e_delivery_not_found");
    return evidence;
};

const verifyReplyPreview = ({ confirmationToken, preview, actorId, attachments, operationId }) => {
    verifyPreviewToken(confirmationToken, {
        inquiryId: preview.inquiry_id,
        actorId,
        threadId: preview.gmail_thread_id,
        replySourceMessageId: preview.reply_source_message_id,
        replySourceAuthorityHash: preview.reply_source_authority_hash,
        recipient: preview.recipient,
        ccAddresses: preview.cc_addresses,
        subject: preview.subject,
        body: preview.body,
        mode: preview.mode,
        operationId,
        attachmentsHash: replyAttachmentsHash(normalizeReplyAttachments(attachments))
    });
};

// The provider receipt is durable before these independently retryable
// projections. Neither this helper nor its callers dispatch another email.
const finishAcceptedReply = async (attempt, receipt, fetchImpl) => {
    try {
        const audited = await supabaseRequest("/rest/v1/rpc/paui114_record_reply_audit", {
            method: "POST", body: JSON.stringify({ p_operation_key: attempt.operation_key })
        }, fetchImpl);
        if (audited !== true) throw Error("mail_audit_unavailable");
        const synced = await syncCase({ inquiryId: attempt.inquiry_id, actorId: attempt.actor_id, linkedOnly: true }, fetchImpl);
        if (!synced.messages.some(message => message.id === receipt.gmail_message_id
            && message.thread_id === receipt.gmail_thread_id && message.direction === "outbound")) {
            throw Error("mail_index_pending");
        }
        return { ...receipt, ...synced, readback_pending: false };
    } catch {
        return { ...receipt, readback_pending: true };
    }
};

const sendReply = async ({ inquiryId, actorId, body, attachments = [], mode = "normal", ccAddresses, confirmationToken, replySourceMessageId, replySourceThreadId, replySourceDeliveryId, subjectOverride, deliveryTrace, verifyDispatchActor, deliveryOperation }, fetchImpl = fetch) => {
    updateDeliveryTrace(deliveryTrace, { phase: "preview_validation" });
    const normalizedAttachments = normalizeReplyAttachments(attachments);
    const normalizedMode = replyMode(mode);
    const operationId = deliveryOperation?.operationId;
    if (deliveryOperation?.requireOperationId && !/^[a-f0-9]{64}$/u.test(operationId || "")) throw Error("invalid_mail_attempt");
    const preview = await replyPreview({ inquiryId, actorId, body, attachments: normalizedAttachments, mode: normalizedMode, ccAddresses, replySourceMessageId, replySourceThreadId, replySourceDeliveryId, subjectOverride,operationProtocol:Boolean(deliveryOperation?.requireOperationId) }, fetchImpl);
    verifyReplyPreview({ confirmationToken, preview, actorId, attachments: normalizedAttachments, operationId });
    updateDeliveryTrace(deliveryTrace, { phase: "reply_source_validation" });
    const implicitApproval = signedPreviewPayload(confirmationToken).replySourceExplicit === false;
    const thread = await gmailThread(preview.gmail_thread_id, fetchImpl);
    const currentMessages = (thread.messages || []).map(normalizeMessage);
    const source = currentMessages
        .find((message) => message.id === preview.reply_source_message_id && message.thread_id === preview.gmail_thread_id);
    if (!source) throw new Error("invalid_reply_source");
    let currentInquiry = await getInquiry(inquiryId, fetchImpl);
    if (currentInquiry.id !== inquiryId) throw new Error("invalid_reply_source");
    const closedReply=currentInquiry.status==='closed';
    if(currentInquiry.status==='closed'){
        if(normalizedMode!=='normal'||!deliveryOperation?.requireOperationId||!preview.reply_source_explicit||replySourceDeliveryId!==undefined)throw Error('reply_case_closed');
        currentInquiry=await closedReplyInquiry(currentInquiry,actorId,preview.reply_source_message_id,fetchImpl);
    }
    const currentRecipient = guardReplySource(currentInquiry, source);
    const original = replySourceDeliveryId === undefined ? null : await intakeFollowUpProof({
        inquiry:currentInquiry, deliveryId:replySourceDeliveryId,
        readMessage:async id=>(thread.messages || []).find(raw=>raw.id===id)
    },fetchImpl);
    const authorityHash=original?.authorityHash || replySourceHash(source);
    if (authorityHash !== preview.reply_source_authority_hash || !sameAddress(currentRecipient, preview.recipient)) {
        throw new Error("invalid_reply_source");
    }
    if (!preview.reply_source_explicit || implicitApproval) {
        for (const message of currentMessages) {
            if (message.thread_id !== preview.gmail_thread_id) throw new Error("invalid_reply_source");
            if (!sameAddress(guardReplySource(currentInquiry, message), currentInquiry.email)) throw new Error("invalid_reply_source");
        }
    }
    const intakeMessages = original ? (thread.messages || [])
        .filter(raw=>!(raw.labelIds || []).some(label=>["DRAFT","TRASH","SPAM"].includes(label)))
        .map(normalizeMessage) : [];
    if (original) {
        if (intakeMessages.some(message=>message.thread_id!==preview.gmail_thread_id ||
            !sameAddress(guardReplySource(currentInquiry,message),currentInquiry.email))) {
            throw new Error("invalid_reply_source");
        }
        await guardMessageAttributions({inquiryId,messages:intakeMessages,allowMissing:true},fetchImpl);
        if (!original.link) await bindIntakeFollowUp({inquiryId,source:original.source,actorId},fetchImpl);
    }
    updateDeliveryTrace(deliveryTrace, { phase: "gmail_oauth" });
    const config = mailConfig();
    const token = await getGmailAccessToken(config, fetchImpl);
    let latestInquiry = await getInquiry(inquiryId, fetchImpl);
    if((latestInquiry.status==='closed')!==closedReply)throw Error('reply_case_closed');
    if(latestInquiry.status==='closed')latestInquiry=await closedReplyInquiry(latestInquiry,actorId,preview.reply_source_message_id,fetchImpl);
    if (latestInquiry.id !== inquiryId || (replyCaseEnded(latestInquiry)&&latestInquiry.status!=='closed')) throw new Error("reply_case_closed");
    if (!sameAddress(guardReplySource(latestInquiry, source), preview.recipient)) throw new Error("invalid_reply_source");
    if (original) {
        const proof = await intakeFollowUpProof({inquiry:latestInquiry,deliveryId:original.delivery.id},fetchImpl);
        if (!proof.link || proof.authorityHash !== preview.reply_source_authority_hash) throw new Error("invalid_reply_source");
        await guardMessageAttributions({inquiryId,messages:intakeMessages,allowMissing:true},fetchImpl);
    } else {
        const [progress, links] = await Promise.all([
            supabaseRequest("/rest/v1/pa_case_progress?" + replyProgressQuery(inquiryId), {}, fetchImpl),
            getLinks(inquiryId, fetchImpl)
        ]);
        if (replyProgressEnded(progress, inquiryId) && latestInquiry.status!=='closed') throw new Error("reply_case_closed");
        if (!links.some((link) => link.gmail_thread_id === preview.gmail_thread_id && link.inquiry_id === inquiryId)) {
            throw new Error("gmail_thread_not_linked");
        }
        const approvedMessages = !preview.reply_source_explicit || implicitApproval ? currentMessages : [source];
        if (approvedMessages.some(message => !sameAddress(guardReplySource(latestInquiry, message), preview.recipient))) {
            throw new Error("invalid_reply_source");
        }
        await guardMessageAttributions({ inquiryId, messages: approvedMessages }, fetchImpl);
    }
    if (verifyDispatchActor) await verifyDispatchActor();
    const attempt = deliveryOperation && mailAttempt({
        inquiryId, actorId, lookupKey: operationId || deliveryOperation.lookupKey, preview, attachments: normalizedAttachments,
        confirmationFingerprint: operationId ? crypto.createHash("sha256").update(confirmationToken).digest("hex") : undefined
    });
    const auditDetails = {
        reply_mode: normalizedMode,
        communication_kind: normalizedMode === "estimate_submission" ? "estimate_submission" : "reply",
        reply_source_message_id: preview.reply_source_message_id,
        attachment_count: normalizedAttachments.length,
        cc_count: preview.cc_addresses.length,
        attachment_filenames: normalizedAttachments.map((attachment) => attachment.filename)
    };
    const raw = buildRawMessage({
        to: preview.recipient,
        cc: preview.cc_addresses,
        subject: preview.subject,
        body: preview.body,
        messageType: "customer_receipt",
        messageId: attempt?.rfc_message_id,
        replyHeaders: { inReplyTo: source.rfc_message_id, references: replyReferences(source.references, source.rfc_message_id) },
        attachments: normalizedAttachments,
        config
    });
    if (attempt) {
        attempt.reply_audit_details = auditDetails;
        attempt.paui144_protocol = 1;
        updateDeliveryTrace(deliveryTrace, { operation_reserved_or_pending: true });
        let reservation;
        if(latestInquiry.status==='closed'){
            const decision=await supabaseRequest('/rest/v1/rpc/paui139_reserve_closed_reply',{
                method:'POST',body:JSON.stringify({p_actor:actorId,p_case:inquiryId,p_message:preview.reply_source_message_id,p_attempt:attempt})
            },fetchImpl);
            if(decision==='created'||decision==='existing')reservation={created:decision==='created',row:attempt};
            else if(decision==='conflict')throw Error('mail_operation_conflict');
            else if(decision==='unresolved')throw Error('case_reply_unresolved');
            else throw Error('mail_outcome_unknown');
        }else reservation = await reserveMailAttempt(attempt, fetchImpl);
        if (!reservation.created) {
            const result = await readMailResult(reservation.row, fetchImpl);
            if (!result) throw Error("mail_outcome_unknown");
            return finishAcceptedReply(reservation.row, result, fetchImpl);
        }
        // A lost or negative start response must never reach the provider.
        const started = await supabaseRequest('/rest/v1/rpc/paui144_begin_reply', {
            method:'POST', body:JSON.stringify({p_actor:actorId,p_case:inquiryId,p_operation:attempt.operation_key})
        }, fetchImpl);
        if (started !== 'started') throw Error('mail_outcome_unknown');
    }
    updateDeliveryTrace(deliveryTrace, { phase: "gmail_api_request", provider_request_started: true });
    const response = await fetchImpl("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ threadId: preview.gmail_thread_id, raw })
    });
    updateDeliveryTrace(deliveryTrace, { phase: "gmail_api_response", provider_response_received: true, provider_http_status: response.status });
    if (!response.ok) throw new Error(`gmail_send_${response.status}`);
    const sent = await response.json();
    updateDeliveryTrace(deliveryTrace, { phase: "gmail_response_validation" });
    if (!validGmailId(sent?.id) || ((original || attempt) && sent.threadId!==preview.gmail_thread_id)) throw new Error("gmail_send_invalid");
    const receipt = { gmail_message_id: sent.id, gmail_thread_id: preview.gmail_thread_id };
    if (attempt) {
        const recorded=await recordAcceptedMail(attempt, receipt, fetchImpl);
        if(latestInquiry.status==='closed'){
            try{await releaseClosedReplyAfterReceipt(attempt,fetchImpl);}catch{return {...recorded,readback_pending:true,action_resolution_pending:true};}
        }
        return finishAcceptedReply(attempt,recorded,fetchImpl);
    }
    await audit(inquiryId, actorId, "gmail_case_reply_sent", { ...auditDetails, ...receipt }, fetchImpl);
    const synced = await syncCase({ inquiryId, actorId, linkedOnly:Boolean(original) }, fetchImpl);
    return { ...receipt, ...synced };
};

const releaseClosedReplyAfterReceipt = async (attempt,fetchImpl) => {
    const rows=await selectRows('paui139_closed_reply_action',new URLSearchParams({inquiry_id:`eq.${attempt.inquiry_id}`,select:'dispatch_operation',limit:'2'}),fetchImpl);
    if(!Array.isArray(rows)||rows.length>1)throw Error('closed_reply_unavailable');
    if(!rows.length||!rows[0].dispatch_operation)return;
    if(rows[0].dispatch_operation!==attempt.operation_key)throw Error('closed_reply_changed');
    await supabaseRequest('/rest/v1/rpc/paui139_finish_closed_reply_send',{
        method:'POST',body:JSON.stringify({p_actor:attempt.actor_id,p_case:attempt.inquiry_id,p_operation:attempt.operation_key})
    },fetchImpl);
};
const cancelPreparedReply = async ({ inquiryId, actorId, operationKey }, fetchImpl = fetch) => {
    if (!isUuid(inquiryId) || !isUuid(actorId) || !/^[a-f0-9]{64}$/u.test(operationKey || '')) throw Error('invalid_mail_attempt');
    const state=await supabaseRequest('/rest/v1/rpc/paui144_cancel_reply', {
        method:'POST',body:JSON.stringify({p_actor:actorId,p_case:inquiryId,p_operation:operationKey})
    },fetchImpl);
    if (!['cancelled','unknown'].includes(state)) throw Error('mail_outcome_unknown');
    return {state};
};
const preparedReplyStatus = async ({ inquiryId, actorId, operationKey }, fetchImpl = fetch) => {
    if (!isUuid(inquiryId) || !isUuid(actorId) || !/^[a-f0-9]{64}$/u.test(operationKey || '')) throw Error('invalid_mail_attempt');
    const state=await supabaseRequest('/rest/v1/rpc/paui144_reply_status', {
        method:'POST',body:JSON.stringify({p_actor:actorId,p_case:inquiryId,p_operation:operationKey})
    },fetchImpl);
    if (!['reserved','started','cancelled','unknown'].includes(state)) throw Error('mail_outcome_unknown');
    return {state};
};
const reconcileReply = async ({ inquiryId, actorId, lookupKey }, fetchImpl = fetch) => {
    const inquiry=await getInquiry(inquiryId, fetchImpl);
    const attempt = await readMailAttempt({ inquiryId, actorId, lookupKey }, fetchImpl);
    if (!attempt) return { state: "unknown" };
    const stored = await readMailResult(attempt, fetchImpl);
    if (stored) {
        if(inquiry.status==='closed')try{await releaseClosedReplyAfterReceipt(attempt,fetchImpl);}catch{return {...stored,readback_pending:true,action_resolution_pending:true};}
        return finishAcceptedReply(attempt, stored, fetchImpl);
    }
    const proof = await matchSentAttempt(attempt, {
        list: messageId => gmailJson("/messages?" + new URLSearchParams({ q: "in:sent rfc822msgid:" + messageId, maxResults: "2" }), {}, fetchImpl),
        read: id => gmailMessage(id, fetchImpl),
        normalize: normalizeMessage
    });
    if(proof.state!=='sent')return proof;
    const recorded=await recordAcceptedMail(attempt,proof,fetchImpl);
    if(inquiry.status==='closed')try{await releaseClosedReplyAfterReceipt(attempt,fetchImpl);}catch{return {...recorded,readback_pending:true,action_resolution_pending:true};}
    return finishAcceptedReply(attempt,recorded,fetchImpl);
};

module.exports = { gmailJson, gmailMessage, getGlobalThreadLink, attachmentContentDisposition, caseReference, detectCandidatesFailIsolated, EMPTY_REPLY_ATTACHMENTS_HASH, findStandaloneDelivery, probeStandaloneDelivery, getAttachment, getAttachmentBinary, getBoundAttachmentVariantBinary, inspectExpiredEmptyStandalonePreview, linkIntakeFollowUp, managedReplyMetadata, manualLink, normalizeMessage, portalDocuments, productionE2eMessageId, reconcileEstimateSubmission, readIntakeReplyContext, replyContentPreview, replyContext, replyPreview, replyReferences, replySubject, restoreManagedOriginalFilenames, safeAttachmentFilename, sendReply, sendStandalone, standaloneContentPreview, standalonePreview, streamAttachmentResponse, syncCase, validGmailAttachmentReference, validGmailId };
module.exports.mailboxProfile = mailboxProfile;
module.exports.markMailHandled = markMailHandled;
module.exports.resolveClosedReply = resolveClosedReply;
module.exports.closeForRecontact = closeForRecontact;
module.exports.syncRecontactCases = syncRecontactCases;
module.exports.MAIL_BODY_PREVIEW_LIMIT = MAIL_BODY_PREVIEW_LIMIT;
module.exports.verifyReplyPreview = verifyReplyPreview;
module.exports.replyPreviewToken = replyPreviewToken;
module.exports.verifyPreviewToken = verifyPreviewToken;
module.exports.reconcileReply = reconcileReply;
module.exports.cancelPreparedReply = cancelPreparedReply;
module.exports.preparedReplyStatus = preparedReplyStatus;
module.exports.sendNewCommercial = sendNewCommercial;
module.exports.projectNewCommercialDelivery = projectNewCommercialDelivery;
module.exports.verifyNewCommercialDelivery = verifyNewCommercialDelivery;
module.exports.reconcileIntakeFollowUp = reconcileIntakeFollowUp;
