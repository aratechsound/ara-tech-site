const { cancelPreparedReply, preparedReplyStatus, closeForRecontact, getAttachmentBinary, manualLink, markMailHandled, resolveClosedReply, portalDocuments, reconcileEstimateSubmission, reconcileReply, replyContext, replyPreview, sendReply, streamAttachmentResponse, syncCase, syncRecontactCases, validGmailId } = require("./_pa-gmail.cjs");
const { listUnlinkedMail, syncUnlinkedMail, decideUnlinkedMail, reviewUnlinkedMail } = require("./_ara-unlinked-mail.cjs");
const { verifyAdmin } = require("./_pa-mail.cjs");
const { linkIntakeFollowUp, mailboxProfile } = require("./_pa-gmail.cjs");
const { applyOriginPolicy, checkRateLimit, isRateLimitUnavailable } = require("./_request-security.cjs");
const { workspaceRequest, dispatchWorkspaceRead } = require("./_pa-workspace-handler.cjs");

// Reply attachments are transferred only through this authenticated JSON route.
// Keep the decoded attachment allowance lower than the function request ceiling
// so ordinary PDF, image and Office files can be sent without accepting an
// unbounded base64 body.
const MAX_BODY_BYTES = 4_500_000;
const ACTION_POLICY = Object.freeze({
    inbox_list: "PA_GMAIL_SYNC",
    inbox_review: "PA_GMAIL_ATTACHMENT_GET",
    inbox_attachment: "PA_GMAIL_ATTACHMENT_GET",
    inbox_sync: "PA_GMAIL_SYNC",
    inbox_decide: "PA_GMAIL_MANUAL_LINK",
    sync: "PA_GMAIL_SYNC",
    mark_handled: "PA_GMAIL_SYNC",
    resolve_closed_reply: "PA_GMAIL_SYNC",
    close_for_recontact: "PA_GMAIL_SYNC",
    sync_recontact: "PA_GMAIL_SYNC",
    manual_link: "PA_GMAIL_MANUAL_LINK",
    link_intake_follow_up: "PA_GMAIL_MANUAL_LINK",
    attachment_download: "PA_GMAIL_ATTACHMENT_GET",
    portal_documents: "PA_GMAIL_ATTACHMENT_GET",
    reply_context: "PA_GMAIL_REPLY_PREVIEW",
    reply_preview: "PA_GMAIL_REPLY_PREVIEW",
    send_reply: "PA_GMAIL_SEND_REPLY",
    send_confirmed_reply: "PA_GMAIL_SEND_REPLY",
    cancel_prepared_reply: "PA_GMAIL_SEND_REPLY",
    prepared_reply_status: "PA_GMAIL_REPLY_PREVIEW",
    reconcile_reply: "PA_GMAIL_REPLY_PREVIEW",
    reconcile_estimate_submission: "PA_GMAIL_RECONCILE_ESTIMATE"
});

const parseBody = (request) => {
    let value;
    try { value = request.body && typeof request.body === "object" && !Buffer.isBuffer(request.body) ? request.body : JSON.parse(String(request.body || "")); } catch { throw new Error("invalid_input"); }
    if (!value || Array.isArray(value) || Buffer.byteLength(JSON.stringify(value), "utf8") > MAX_BODY_BYTES) throw new Error("invalid_input");
    return value;
};
const bearer = (request) => {
    const match = String(request.headers?.authorization || "").match(/^Bearer ([^\s]+)$/u);
    if (!match) throw new Error("not_authorized");
    return match[1];
};
const sendJson = (response, status, payload) => {
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "private, no-store, max-age=0");
    response.setHeader("X-Content-Type-Options", "nosniff");
    return response.status(status).json(payload);
};

module.exports = async (request, response) => {
    const workspace = workspaceRequest(request);
    if (workspace) return dispatchWorkspaceRead(workspace, response);
    if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        return sendJson(response, 405, { ok: false, code: "method_not_allowed" });
    }
    if (!applyOriginPolicy(request, response)) return sendJson(response, 403, { ok: false, code: "invalid_origin" });
    let replyTrace;
    const rejection = code => ({ ok: false, code, ...(replyTrace && { delivery_attempt: "not_started" }) });
    try {
        const accessToken = bearer(request);
        const user = await verifyAdmin(accessToken);
        const input = parseBody(request);
        // Keep mandatory admin/Origin checks. This diagnostic must not consume
        // a DB rate bucket; verifyAdmin's existing work_admins SELECT remains.
        if (input.action === "mailbox_profile") return sendJson(response, 200, {
            ok: true, result: await mailboxProfile()
        });
        if (typeof input.action !== "string" || !Object.hasOwn(ACTION_POLICY, input.action)) throw new Error("invalid_action");
        if (["send_reply", "send_confirmed_reply"].includes(input.action)) replyTrace = {};
        const rate = await checkRateLimit({ request, policyName: ACTION_POLICY[input.action], scope: user.id });
        if (!rate.allowed) {
            response.setHeader("Retry-After", String(Math.max(1, rate.retryAfter)));
            return sendJson(response, 429, rejection("rate_limited"));
        }
        if (input.action === "inbox_list") return sendJson(response, 200, { ok: true, result: await listUnlinkedMail({actorId:user.id,cursor:input.cursor}) });
        if (input.action === "inbox_review") return sendJson(response, 200, {ok:true,result:await reviewUnlinkedMail({messageId:input.gmail_message_id})});
        if (input.action === "inbox_attachment") return streamAttachmentResponse(response,await reviewUnlinkedMail({messageId:input.gmail_message_id,attachmentId:input.gmail_attachment_id}));
        if (input.action === "inbox_sync") return sendJson(response, 200, { ok: true, result: await syncUnlinkedMail({ actorId: user.id }) });
        if (input.action === "inbox_decide") return sendJson(response, 200, { ok: true, result: await decideUnlinkedMail({ actorId: user.id,
            messageId: input.gmail_message_id, action: input.decision, caseId: input.inquiry_id,
            customerName: input.customer_name, customerEmail: input.customer_email, caseType: input.case_type }) });
        if (input.action === 'mark_handled') return sendJson(response, 200, {ok:true,result:await markMailHandled({inquiryId:input.inquiry_id,actorId:user.id,lastSeenInboundAt:input.last_seen_inbound_at,visibleInboundIds:input.visible_inbound_ids})});
        if (input.action === 'resolve_closed_reply') return sendJson(response, 200, {ok:true,result:await resolveClosedReply({inquiryId:input.inquiry_id,actorId:user.id,revision:input.revision})});
        if (input.action === 'close_for_recontact') return sendJson(response, 200, {ok:true,result:await closeForRecontact({inquiryId:input.inquiry_id,actorId:user.id,revision:input.revision})});
        if (input.action === 'sync_recontact') return sendJson(response, 200, {ok:true,result:await syncRecontactCases({caseIds:input.case_ids,actorId:user.id})});
        if (input.action === "sync") {
            if (input.linked_only !== undefined && typeof input.linked_only !== 'boolean') throw new Error('invalid_input');
            const result = await syncCase({ inquiryId: input.inquiry_id, actorId: user.id, linkedOnly: input.linked_only === true });
            return sendJson(response, 200, { ok: true, result });
        }
        if (input.action === "manual_link") {
            if (!validGmailId(input.gmail_thread_id)) throw new Error("invalid_gmail_thread");
            const result = await manualLink({
                inquiryId: input.inquiry_id,
                gmailThreadId: input.gmail_thread_id,
                conversationRole: input.conversation_role,
                actorId: user.id
            });
            return sendJson(response, 200, { ok: true, result });
        }
        if (input.action === "link_intake_follow_up") {
            const result = await linkIntakeFollowUp({
                inquiryId: input.inquiry_id, deliveryId: input.delivery_id, actorId: user.id
            });
            return sendJson(response, 200, { ok: true, result });
        }
        if (input.action === "attachment_download") {
            const attachment = await getAttachmentBinary({
                inquiryId: input.inquiry_id,
                gmailMessageId: input.gmail_message_id,
                gmailAttachmentId: input.gmail_attachment_id
            });
            return streamAttachmentResponse(response, attachment);
        }
        if (input.action === "portal_documents") {
            return sendJson(response, 200, { ok: true, result: await portalDocuments({ inquiryId: input.inquiry_id }) });
        }
        if (input.action === "reply_context") {
            const context = await replyContext({ inquiryId: input.inquiry_id, actorId:user.id,
                replySourceMessageId: input.reply_source_message_id, replySourceThreadId: input.reply_source_thread_id,
                replySourceDeliveryId: input.reply_source_delivery_id });
            return sendJson(response, 200, { ok: true, context });
        }
        if (input.action === "reply_preview") {
            const preview = await replyPreview({
                inquiryId: input.inquiry_id, actorId: user.id, body: input.body, attachments: input.attachments, mode: input.mode,
                ccAddresses: input.cc_addresses, operationProtocol: input.operation_protocol === 1,
                replySourceMessageId: input.reply_source_message_id, replySourceThreadId: input.reply_source_thread_id, replySourceDeliveryId: input.reply_source_delivery_id
            });
            return sendJson(response, 200, { ok: true, preview });
        }
        if (input.action === "reconcile_estimate_submission") {
            const result = await reconcileEstimateSubmission({
                inquiryId: input.inquiry_id, gmailMessageId: input.gmail_message_id,
                gmailThreadId: input.gmail_thread_id, expected: input.expected, accessToken: bearer(request)
            });
            return sendJson(response, 200, { ok: true, result });
        }
        if (input.action === "reconcile_reply") {
            const result = await reconcileReply({ inquiryId: input.inquiry_id, actorId: user.id, lookupKey: input.lookup_key });
            return sendJson(response, 200, { ok: true, result });
        }
        if (input.action === "cancel_prepared_reply") {
            const result = await cancelPreparedReply({ inquiryId:input.inquiry_id, actorId:user.id, operationKey:input.operation_id });
            return sendJson(response, 200, { ok:true, result });
        }
        if (input.action === "prepared_reply_status") {
            const result = await preparedReplyStatus({ inquiryId:input.inquiry_id, actorId:user.id, operationKey:input.operation_id });
            return sendJson(response, 200, { ok:true, result });
        }
        const result = await sendReply({
            inquiryId: input.inquiry_id,
            actorId: user.id,
            body: input.body,
            attachments: input.attachments,
            mode: input.mode,
            ccAddresses: input.cc_addresses,
            confirmationToken: input.confirmation_token,
            deliveryTrace: replyTrace,
            deliveryOperation: input.action === "send_confirmed_reply"
                ? { operationId:input.operation_id, requireOperationId:true }
                : { lookupKey: input.lookup_key },
            replySourceMessageId: input.reply_source_message_id,
            replySourceThreadId: input.reply_source_thread_id,
            replySourceDeliveryId: input.reply_source_delivery_id,
            verifyDispatchActor: async () => {
                if ((await verifyAdmin(accessToken)).id !== user.id) throw new Error("not_authorized");
            }
        });
        return sendJson(response, 200, { ok: true, result });
    } catch (error) {
        const code = String(error?.safeDatabaseReason || error?.message || "");
        if (replyTrace && code === "case_reply_unresolved") return sendJson(response, 409, rejection(code));
        if (replyTrace && code === "mail_operation_conflict") return sendJson(response, 409, { ok: false, code });
        if (replyTrace?.provider_request_started || replyTrace?.operation_reserved_or_pending) {
            return sendJson(response, 409, { ok: false, code: "send_outcome_unknown" });
        }
        if (code === "invalid_mail_attempt") return sendJson(response, 400, rejection(code));
        if (["intake_follow_up_not_linkable", "reply_case_closed", "closed_reply_not_authorized", "closed_reply_changed"].includes(code)) return sendJson(response, 409, rejection(code));
        if (["mail_operation_conflict","mail_page_conflict","mail_link_conflict","mail_attention_changed","inquiry_archived"].includes(code)) return sendJson(response, 409, { ok: false, code, phase:error.phase||'candidate_review', database_code:error.databaseCode||null });
        if (["recontact_case_changed","recontact_not_eligible","recontact_commitment_exists","recontact_mail_check_changed","recontact_new_reply"].includes(code)) return sendJson(response, 409, rejection(code));
        if (code === "gmail_mailbox_mismatch") return sendJson(response, 503, { ok: false, code });
        if (code === "not_authorized") return sendJson(response, 401, rejection(code));
        if (["invalid_mail_decision", "pa_only_operation", "invalid_input", "invalid_action", "invalid_gmail_thread", "invalid_gmail_attachment", "gmail_attachment_not_indexed", "gmail_attachment_not_found", "gmail_attachment_unavailable", "gmail_thread_not_linked", "invalid_reply_source", "reply_target_unavailable", "invalid_reply_cc", "invalid_confirmation", "invalid_reply_attachment", "invalid_reply_mode", "reply_attachments_too_large", "ambiguous_thread_link", "primary_conversation_exists", "inquiry_not_found", "invalid_estimate_reconciliation", "direct_gmail_message_not_indexed"].includes(code)) return sendJson(response, 400, rejection(code));
        if (isRateLimitUnavailable(error)) return sendJson(response, 503, rejection("service_unavailable"));
        const safe = /^(gmail_(?:read|send|oauth)_\d{3}|gmail_send_invalid|gmail_not_configured)$/u.test(code) ? code : "service_unavailable";
        const diagnostic = /^(?:gmail_(?:read|send|oauth)|supabase_)\d{3}$|^(?:gmail_send_invalid|gmail_not_configured|primary_conversation_exists|ambiguous_thread_link)$/u.test(code)
            ? code
            : "unclassified";
        console.error("pa-gmail operation failed", {
            diagnostic,
            error_type: String(error?.name || "Error").replace(/[^A-Za-z0-9_]/gu, "").slice(0, 80),
            upstream_status: Number.isInteger(error?.status) ? error.status : null
        });
        return sendJson(response, 503, rejection(safe));
    }
};

module.exports.MAX_BODY_BYTES = MAX_BODY_BYTES;
