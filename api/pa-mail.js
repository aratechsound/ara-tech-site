const { createHash } = require("node:crypto");
const {
    CONTENT_HEARING_TYPE,
    assertContentHearingMessage,
    buildCustomerHtml,
    cleanBody,
    cleanHeader,
    createScheduleDelivery,
    finalizeContentHearingDelivery,
    finalizeScheduleResult,
    getInquiry,
    normalizeCustomerBody,
    normalizeReplyAttachments,
    replyAttachmentsHash,
    resultForMessageType,
    requireOpenScheduleToken,
    scheduleUrlInMessage,
    retryDelivery,
    safeErrorCode,
    sendScheduleResultAndFinalize,
    sendContentHearingAndFinalize,
    verifyAdmin
} = require("./_pa-mail.cjs");
const { reconcileIntakeFollowUp, replyPreviewToken, verifyPreviewToken } = require("./_pa-gmail.cjs");
const {
    applyOriginPolicy,
    checkRateLimit,
    isOriginAllowed,
    isRateLimitUnavailable
} = require("./_request-security.cjs");
const commercialHandler = require("./_pa-commercial-handler.cjs");

const MAX_BODY_BYTES = 32_000;
// Encoded attachments, filenames and message fields share this request limit.
// Keep the complete UTF-8 JSON body below Vercel's default request limit.
const MAX_INTAKE_BODY_BYTES = 4_400_000;
const INTAKE_PREVIEW_TTL_MS = 10 * 60 * 1000;
// Older deployments ignore attachments on send_content_hearing. They reject
// the new action, so a cached Composer cannot dispatch an incomplete reply.
const CONFIRMED_INTAKE_SEND = "send_content_hearing_confirmed";
const RATE_LIMIT_POLICY_BY_ACTION = Object.freeze({
    send_content_hearing: "PA_MAIL_SEND_CONTENT_HEARING",
    [CONFIRMED_INTAKE_SEND]: "PA_MAIL_SEND_CONTENT_HEARING",
    reconcile_content_hearing: "PA_GMAIL_MANUAL_LINK",
    send_schedule: "PA_MAIL_SEND_SCHEDULE",
    send_confirmed_schedule_mail: "PA_MAIL_SEND_SCHEDULE",
    send_result: "PA_MAIL_SEND_RESULT",
    send_confirmed_schedule_result: "PA_MAIL_SEND_RESULT",
    retry: "PA_MAIL_RETRY"
});

const requestOriginMatchesHost = (request, response) => (
    response ? applyOriginPolicy(request, response) : isOriginAllowed(request)
);

const parseBody = (request) => {
    let input;
    let bodyBytes;
    try {
        if (request.body && typeof request.body === "object" && !Buffer.isBuffer(request.body)) {
            input = request.body;
            bodyBytes = Buffer.byteLength(JSON.stringify(input), "utf8");
        } else {
            const raw = String(request.body || "");
            bodyBytes = Buffer.byteLength(raw, "utf8");
            if (bodyBytes > MAX_INTAKE_BODY_BYTES) throw new Error("invalid_input");
            input = JSON.parse(raw);
        }
    } catch {
        throw new Error("invalid_input");
    }
    const intake = ["preview_content_hearing", CONFIRMED_INTAKE_SEND].includes(input?.action);
    if (!input || typeof input !== "object" || Array.isArray(input)
        || bodyBytes > (intake ? MAX_INTAKE_BODY_BYTES : MAX_BODY_BYTES)) {
        throw new Error("invalid_input");
    }
    return input;
};

const contentHearingConfirmation = (input, inquiry, actorId) => {
    const legacy = input.legacy === true;
    const recipient = String(inquiry.email || "").trim();
    if (inquiry.id !== input.inquiry_id || (!legacy && inquiry.submission_source !== "public_form")
        || !recipient || input.expected_recipient !== recipient) {
        throw new Error("follow_up_recipient_changed");
    }
    cleanHeader(recipient);
    const subject = cleanHeader(input.subject, 240);
    const body = cleanBody(input.body);
    assertContentHearingMessage(subject, body);
    const attachments = normalizeReplyAttachments(input.attachments);
    if (legacy && attachments.length) throw new Error("invalid_reply_attachment");
    const fields = {
        inquiryId: inquiry.id, actorId, threadId: null, replySourceMessageId: null,
        mode: legacy ? "legacy_content_hearing" : CONTENT_HEARING_TYPE,
        recipient, subject, body: normalizeCustomerBody(body), attachmentsHash: replyAttachmentsHash(attachments)
    };
    return { fields, body, attachments };
};

const scheduleMailConfirmation = (input, inquiry, actorId) => {
    const recipient=cleanHeader(String(inquiry.email||"").trim());
    if (inquiry.id !== input.inquiry_id || inquiry.case_type !== "PA_EVENT"
        || input.expected_recipient !== recipient || input.expected_revision !== inquiry.revision) {
        throw Error("schedule_link_changed");
    }
    if (!["request","confirmed","unavailable"].includes(input.kind) || typeof input.operation_key !== "string"
        || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(input.operation_key)) throw Error("invalid_operation");
    const request=input.kind==="request";
    const scheduleUrl=request?String(input.schedule_url||"").trim():null;
    if(request&&!scheduleUrl)throw Error("invalid_schedule_url");
    const subject=cleanHeader(input.subject,240),body=normalizeCustomerBody(cleanBody(input.body));
    if(!subject.includes(inquiry.inquiry_number)||(request&&scheduleUrlInMessage(body)!==scheduleUrl)){
        throw Error("invalid_schedule_message");
    }
    const replySourceAuthorityHash=createHash("sha256").update(JSON.stringify({revision:inquiry.revision,scheduleUrl})).digest("hex");
    return {inquiryId:inquiry.id,actorId,threadId:null,replySourceMessageId:null,replySourceAuthorityHash,
        mode:"schedule:"+input.kind,recipient,subject,body,attachmentsHash:replyAttachmentsHash([]),operationId:input.operation_key};
};

const bearerToken = (request) => {
    const authorization = String(request.headers?.authorization || "");
    const match = authorization.match(/^Bearer ([^\s]+)$/u);
    if (!match) throw new Error("not_authorized");
    return match[1];
};

const sendJson = (response, status, payload) => {
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    response.setHeader("Cache-Control", "private, no-store, max-age=0");
    response.setHeader("X-Content-Type-Options", "nosniff");
    return response.status(status).json(payload);
};

const paMailHandler = async (request, response) => {
    if (request.method !== "POST") {
        response.setHeader("Allow", "POST");
        return sendJson(response, 405, { ok: false, code: "method_not_allowed" });
    }
    if (!requestOriginMatchesHost(request, response)) {
        return sendJson(response, 403, { ok: false, code: "invalid_origin" });
    }

    try {
        const user = await verifyAdmin(bearerToken(request));
        const input = parseBody(request);
        if (input.action === "preview_content_hearing") {
            const inquiry = await getInquiry(input.inquiry_id);
            const { fields, attachments } = contentHearingConfirmation(input, inquiry, user.id);
            const expiresAt = Date.now() + INTAKE_PREVIEW_TTL_MS;
            return sendJson(response, 200, {
                ok: true, html: buildCustomerHtml(fields.body), recipient: fields.recipient, subject: fields.subject,
                attachments: attachments.map(({ filename, mime_type, size }) => ({ filename, mime_type, size })),
                confirmation_token: replyPreviewToken({ ...fields, expiresAt }),
                expires_at: new Date(expiresAt).toISOString()
            });
        }
        if (input.action === "preview_schedule_mail") {
            const inquiry=await getInquiry(input.inquiry_id);
            const fields=scheduleMailConfirmation(input,inquiry,user.id);
            if(input.kind==="request")await requireOpenScheduleToken(inquiry.id,String(input.schedule_url).trim());
            return sendJson(response,200,{ok:true,html:buildCustomerHtml(fields.body),recipient:fields.recipient,subject:fields.subject,
                confirmation_token:replyPreviewToken({...fields,expiresAt:Date.now()+INTAKE_PREVIEW_TTL_MS})});
        }
        const rateLimitPolicy = RATE_LIMIT_POLICY_BY_ACTION[input.action];
        if (!rateLimitPolicy) throw new Error("invalid_action");
        const rate = await checkRateLimit({
            request,
            policyName: rateLimitPolicy,
            scope: user.id
        });
        if (!rate.allowed) {
            response.setHeader("Retry-After", String(Math.max(1, rate.retryAfter)));
            return sendJson(response, 429, { ok: false, code: "rate_limited" });
        }
        const inquiry = await getInquiry(input.inquiry_id);
        let delivery;
        let caseState = null;
        let readbackPending = false;
        if (input.action === "reconcile_content_hearing") {
            const result = await reconcileIntakeFollowUp({ inquiryId: input.inquiry_id,
                deliveryId: input.delivery_id, actorId: user.id });
            return sendJson(response, 200, { ok: true, result });
        }
        if (input.action === CONFIRMED_INTAKE_SEND || input.action === "send_content_hearing") {
            const { fields, body, attachments } = contentHearingConfirmation(input, inquiry, user.id);
            if (attachments.length && input.action !== CONFIRMED_INTAKE_SEND) {
                throw new Error("invalid_reply_attachment");
            }
            verifyPreviewToken(input.confirmation_token, fields);
            const outcome = await sendContentHearingAndFinalize({
                inquiry,
                subject: fields.subject,
                body,
                attachments,
                ...(input.action === CONFIRMED_INTAKE_SEND && {
                    confirmationFingerprint: createHash("sha256").update(input.confirmation_token).digest("hex")
                }),
                actorUserId: user.id
            });
            delivery = outcome.delivery;
            caseState = outcome.caseState;
            if (input.action === CONFIRMED_INTAKE_SEND && delivery.status === "sent") {
                try {
                    const recovered = await reconcileIntakeFollowUp({ inquiryId: inquiry.id,
                        deliveryId: delivery.id, actorId: user.id });
                    caseState ||= recovered.caseState;
                    delivery.attachment_readback_state = recovered.attachment_readback_state;
                } catch {
                    readbackPending = true;
                }
            }
        } else if (input.action === "send_schedule" || input.action === "send_confirmed_schedule_mail") {
            if(input.action==="send_confirmed_schedule_mail"){
                if(input.kind!=="request")throw Error("invalid_schedule_message");
                verifyPreviewToken(input.confirmation_token,scheduleMailConfirmation(input,inquiry,user.id));
            }
            delivery = await createScheduleDelivery({
                inquiry,
                subject: input.subject,
                body: input.body,
                scheduleUrl: input.schedule_url,
                operationKey: input.operation_key,
                actorUserId: user.id
            });
        } else if (input.action === "send_result" || input.action === "send_confirmed_schedule_result") {
            if(input.action==="send_confirmed_schedule_result"){
                if(input.kind!==input.result||input.kind==="request")throw Error("invalid_schedule_result");
                verifyPreviewToken(input.confirmation_token,scheduleMailConfirmation(input,inquiry,user.id));
            }
            const outcome = await sendScheduleResultAndFinalize({
                inquiry,
                result: input.result,
                subject: input.subject,
                body: input.body,
                actorUserId: user.id
            });
            delivery = outcome.delivery;
            caseState = outcome.caseState;
        } else if (input.action === "retry") {
            delivery = await retryDelivery({
                deliveryId: input.delivery_id,
                inquiry,
                actorUserId: user.id
            });
            const result = resultForMessageType(delivery.message_type);
            if (result && delivery.status === "sent") {
                caseState = await finalizeScheduleResult({
                    inquiryId: inquiry.id,
                    delivery,
                    result
                });
            } else if (delivery.message_type === CONTENT_HEARING_TYPE && delivery.status === "sent") {
                caseState = await finalizeContentHearingDelivery({
                    inquiryId: inquiry.id,
                    delivery
                });
            }
        } else {
            throw new Error("invalid_action");
        }

        return sendJson(response, 200, {
            ok: delivery.status === "sent",
            delivery: {
                id: delivery.id,
                message_type: delivery.message_type,
                recipient: delivery.recipient,
                subject: delivery.subject,
                status: delivery.status,
                requested_at: delivery.requested_at,
                sent_at: delivery.sent_at,
                failed_at: delivery.failed_at,
                gmail_message_id: delivery.gmail_message_id,
                gmail_thread_id: delivery.gmail_thread_id,
                error_summary: delivery.error_summary,
                is_retry: delivery.is_retry,
                attempt_number: delivery.attempt_number,
                ...(delivery.attachment_manifest && {
                    body: delivery.body,
                    attachments: delivery.attachment_manifest.files.map(({ filename, mime_type, size }) => ({ filename, mime_type, size })),
                    attachment_readback_state: delivery.attachment_readback_state,
                    readback_pending: readbackPending
                })
            },
            case_state: caseState
        });
    } catch (error) {
        const code = String(error?.message || "");
        if (code === "not_authorized") return sendJson(response, 401, { ok: false, code });
        if (code === "send_already_attempted") return sendJson(response, 409, { ok: false, code });
        if (code === "content_hearing_prepare_failed") return sendJson(response, 503, { ok: false, code });
        if (code === "schedule_token_not_available" || code === "schedule_link_changed") return sendJson(response, 409, { ok: false, code });
        if ([
            "invalid_input",
            "invalid_action",
            "invalid_inquiry",
            "invalid_delivery",
            "invalid_header",
            "invalid_body",
            "invalid_confirmation",
            "invalid_reply_attachment",
            "reply_attachments_too_large",
            "invalid_operation",
            "content_hearing_not_allowed",
            "follow_up_recipient_changed",
            "content_hearing_delivery_not_sent",
            "content_hearing_transition_failed",
            "invalid_content_hearing_message",
            "invalid_schedule_url",
            "invalid_schedule_message",
            "invalid_schedule_result",
            "invalid_result_message",
            "unsafe_customer_message",
            "result_not_allowed",
            "result_delivery_not_sent",
            "result_transition_failed",
            "schedule_response_not_found",
            "schedule_not_allowed",
            "retry_not_allowed",
            "inquiry_not_found",
            "delivery_not_found"
        ].includes(code)) {
            return sendJson(response, 400, { ok: false, code });
        }
        if (isRateLimitUnavailable(error)) {
            console.error("pa-mail delivery failed", "service_unavailable");
            return sendJson(response, 503, { ok: false, code: "service_unavailable" });
        }
        const safeCode = safeErrorCode(error);
        console.error("pa-mail delivery failed", safeCode);
        return sendJson(response, 503, { ok: false, code: "service_unavailable" });
    }
};

const handler = (request, response) => request.query?.surface === "commercial"
    ? commercialHandler(request, response)
    : paMailHandler(request, response);

module.exports = handler;

module.exports.MAX_BODY_BYTES = MAX_BODY_BYTES;
module.exports.bearerToken = bearerToken;
module.exports.parseBody = parseBody;
module.exports.requestOriginMatchesHost = requestOriginMatchesHost;
