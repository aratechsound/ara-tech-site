const { createService, SAFE } = require('./_pa-commercial.cjs');
const { verifyAdmin, isUuid } = require('./_pa-mail.cjs');
const { streamAttachmentResponse } = require('./_pa-gmail.cjs');
const { applyOriginPolicy, checkRateLimit } = require('./_request-security.cjs');
const canReopenPaidCase = actorId => {
  const ownerId=process.env.PA_MAIL_OWNER_USER_ID;
  return isUuid(ownerId)&&actorId===ownerId;
};

const ACTIONS = new Set([
  'confirmation_document_read','confirmation_pdf_read','confirmation_email_read',
  'issue_direct_confirmation_and_send', 'issue_draft_confirmation', 'issue_draft_confirmation_and_send', 'estimate_draft_preview', 'queue_estimate_draft_and_send',
  'payment_basis_snapshot','select_payment_basis','confirm_payment_basis','cancel_payment_confirmation','register_invoice_basis','change_invoice_dates','close_business_case','invoice_draft_preview','queue_invoice_draft_and_send',
  'snapshot', 'document', 'confirmation_draft_preview', 'estimate_amount_preview', 'confirmation_preview', 'confirmation_receipt_preview', 'confirmation_send_preview', 'confirmation_send_receipt_preview', 'begin_revision', 'issue_estimate', 'issue_confirmation', 'replace_confirmation', 'revoke_confirmation',
  'confirm_settlement', 'create_billing', 'change_billing_payment_dates', 'record_payment', 'record_prepayment', 'adjust_payment',
  'close_case', 'reopen_case', 'reopen_paid_case', 'dispatch_outbox', 'recovery_candidates', 'recovery_preview', 'recover_estimate',
  'correct_estimate', 'remind_confirmation', 'create_change_proposal', 'create_confirmed_change_proposal',
  'record_change_agreement', 'apply_billing_change', 'record_refund', 'record_cancellation_settlement', 'composer_preview',
  'create_production_e2e_clone', 'arm_production_e2e_failpoint', 'reconcile_production_e2e_unknown',
  'production_e2e_recovery_preview', 'recover_production_e2e_delivery', 'archive_production_e2e_case'
]);

function createHandler({ service = createService(), admin = verifyAdmin, rate = checkRateLimit } = {}) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const json = (status, data) => res.status(status).json(data);
    if (!['GET','POST'].includes(req.method)) {
      res.setHeader('Allow', 'GET, POST');
      return json(405, { ok: false, code: 'method_not_allowed' });
    }
    if (!applyOriginPolicy(req, res)) return json(403, { ok: false, code: 'invalid_origin' });
    try {
      const bearer = String(req.headers?.authorization || '').match(/^Bearer (\S+)$/u)?.[1];
      if(req.method==='GET'){
        const query=new URL(req.url,'https://ara-tech.cc').searchParams;
        const view=query.get('view');
        const caseId=query.get('case_id');
        const documentFingerprint=query.get('document_fingerprint');
        const profileFields=['contract_type','rental_start_year','rental_end_year','rental_quote_sha256'];
        const archived=view==='archived-confirmation'&&isUuid(caseId)&&isUuid(query.get('offer_id'))
          &&/^[1-9][0-9]*$/u.test(query.get('version')||'')&&['issued','accepted'].includes(query.get('copy'));
        const sentRead=view==='sent-commercial'&&isUuid(caseId)&&isUuid(query.get('job_id'));
        const profiled=profileFields.some(key=>query.has(key));
        const draftInput={case_id:caseId,document_fingerprint:documentFingerprint,
          ...(profiled&&{profiled:true,...Object.fromEntries(profileFields.map(key=>[key,query.get(key)]))})};
        const draftDocument=view==='draft-document'&&query.getAll('case_id').length===1&&!query.has('document_fingerprint');
        const draftBound=['draft-receipt','draft-email-audit'].includes(view)&&query.getAll('case_id').length===1
          &&query.getAll('document_fingerprint').length===1&&/^[a-f0-9]{64}$/u.test(documentFingerprint);
        if(req.headers['sec-fetch-site']==='cross-site'||query.getAll('surface').length!==1||query.get('surface')!=='commercial'
          ||query.getAll('view').length!==1||![...query.keys()].every(key=>['surface','view','case_id',...(archived?['offer_id','version','copy']:sentRead?['job_id','attachment']: ['document_fingerprint',...profileFields])].includes(key)&&query.getAll(key).length===1)
          ||(profiled&&!draftDocument&&!draftBound)
          ||!(archived||sentRead||draftDocument||draftBound||!query.has('document_fingerprint')
             &&(view==='summary'&&!query.has('case_id')||view==='case'&&query.getAll('case_id').length===1))){
          throw Error('invalid_commercial_request');
        }
        const authStart=performance.now();
        const actor=await admin(bearer);
        if(archived)return streamAttachmentResponse(res,await service.archivedConfirmation({case_id:caseId,offer_id:query.get('offer_id'),version:query.get('version'),copy:query.get('copy')}));
        if(sentRead){
          const input={case_id:caseId,job_id:query.get('job_id')};
          if(query.has('attachment')){
            const index=query.get('attachment');
            if(!/^\d{1,2}$/u.test(index))throw Error('invalid_commercial_request');
            return streamAttachmentResponse(res,await service.readSentCommercial({...input,index},actor));
          }
          return json(200,{ok:true,result:await service.readSentCommercial(input,actor)});
        }
        if(draftDocument)return json(200,{ok:true,result:await service.confirmationDraftDocument(draftInput)});
        if(draftBound&&view==='draft-email-audit')return json(200,{ok:true,result:await service.confirmationDraftAuditPreview(draftInput)});
        if(draftBound)return streamAttachmentResponse(res,await service.confirmationDraftReceipt(draftInput));
        const dataStart=performance.now();
        const result=view==='case'?{...await service.deskCase(query.get('case_id')),can_reopen_paid_case:canReopenPaidCase(actor.id)}
          :await service.deskSummaries();
        if(view==='summary')res.setHeader('Server-Timing', `auth;dur=${Math.round(dataStart-authStart)}, data;dur=${Math.round(performance.now()-dataStart)}`);
        return json(200,{ok:true,result});
      }
      const input = typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : JSON.parse(String(req.body || ''));
      if (!input || Array.isArray(input) || !ACTIONS.has(input.action) || Buffer.byteLength(JSON.stringify(input)) > 8_000_000) {
        throw Error('invalid_commercial_request');
      }
      const actor = await admin(bearer);
      const limit = await rate({ request: req, policyName: 'PA_COMMERCIAL_ADMIN', scope: actor.id });
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfter || 60));
        return json(429, { ok: false, code: 'rate_limited' });
      }
      let result;
      switch (input.action) {
        case 'snapshot': result = {...await service.snapshot(input.case_id),can_reopen_paid_case:canReopenPaidCase(actor.id)}; break;
        case 'payment_basis_snapshot': result=await service.paymentBasisSnapshot(input.case_id); break;
        case 'select_payment_basis':
        case 'confirm_payment_basis':
        case 'cancel_payment_confirmation':
        case 'register_invoice_basis':
        case 'change_invoice_dates':
        case 'close_business_case':
          if(!canReopenPaidCase(actor.id))throw Error('not_authorized');
          result=await ({select_payment_basis:service.selectPaymentBasis,confirm_payment_basis:service.confirmPaymentBasis,cancel_payment_confirmation:service.cancelPaymentConfirmation,register_invoice_basis:service.registerInvoiceBasis,change_invoice_dates:service.changeInvoiceDates,close_business_case:service.closeBusinessCase}[input.action])(input,actor);break;
        case 'document': return streamAttachmentResponse(res, await service.document(input.case_id, input.document_id));
        case 'confirmation_document_read':
        case 'confirmation_pdf_read':
        case 'confirmation_email_read': {
          if(!isUuid(input.case_id)||typeof input.special_notes!=='string'||!input.special_notes.trim()
            ||input.action!=='confirmation_document_read'&&!/^[a-f0-9]{64}$/u.test(input.document_fingerprint))
            throw Error('invalid_commercial_request');
          const draft={...input,profiled:true};
          if(input.action==='confirmation_pdf_read')return streamAttachmentResponse(res,await service.confirmationDraftReceipt(draft));
          result=input.action==='confirmation_document_read'?await service.confirmationDraftDocument(draft):await service.confirmationDraftAuditPreview(draft);
          break;
        }
        case 'confirmation_draft_preview': result = await service.confirmationDraftPreview(input, actor); break;
        case 'estimate_amount_preview': result = await service.estimateAmountPreview(input); break;
        case 'estimate_draft_preview': result = await service.estimateDraftPreview(input, actor); break;
        case 'invoice_draft_preview': result = await service.invoiceDraftPreview(input, actor); break;
        case 'queue_invoice_draft_and_send': result = await service.queueInvoiceDraftAndSend(input, actor); break;
        case 'queue_estimate_draft_and_send': result = await service.queueEstimateDraftAndSend(input, actor); break;
        case 'issue_draft_confirmation': result = await service.issueDraftConfirmation(input, actor); break;
        case 'issue_draft_confirmation_and_send': result = await service.issueDraftConfirmationAndSend(input, actor); break;
        case 'confirmation_preview': result = await service.confirmationPreview(input, actor); break;
        case 'confirmation_receipt_preview': return streamAttachmentResponse(res, await service.confirmationReceiptPreview(input, actor));
        case 'confirmation_send_preview': result = await service.confirmationSendPreview(input, actor); break;
        case 'confirmation_send_receipt_preview': return streamAttachmentResponse(res, await service.confirmationSendReceiptPreview(input, actor));
        case 'begin_revision': result = await service.beginRevision(input, actor); break;
        case 'issue_estimate': result = await service.issueEstimate(input, actor); break;
        case 'issue_confirmation': result = await service.issueConfirmation(input, actor); break;
        case 'issue_direct_confirmation_and_send': result = await service.issueDirectConfirmationAndSend(input, actor); break;
        case 'replace_confirmation': result = await service.replaceConfirmation(input, actor); break;
        case 'revoke_confirmation': result = await service.revoke(input, actor); break;
        case 'confirm_settlement': result = await service.settle(input, actor); break;
        case 'create_billing': result = await service.createBilling(input, actor); break;
        case 'change_billing_payment_dates': result = await service.changeBillingPaymentDates(input, actor); break;
        case 'record_payment': result = await service.recordPayment(input, actor); break;
        case 'record_prepayment': result = await service.recordPrepayment(input, actor); break;
        case 'adjust_payment': result = await service.adjustPayment(input, actor); break;
        case 'close_case': throw Error('business_completion_required');
        case 'reopen_case':
        case 'reopen_paid_case':
          if(!canReopenPaidCase(actor.id))throw Error('not_authorized');
          result = await service.reopenPaidCase(input, actor); break;
        case 'dispatch_outbox': result = await service.dispatch(input, actor); break;
        case 'recovery_candidates': result = await service.recoveryCandidates(input.case_id); break;
        case 'recovery_preview': result = await service.recoveryPreview(input); break;
        case 'recover_estimate': result = await service.recoverEstimate(input, actor); break;
        case 'correct_estimate': result = await service.correctEstimate(input, actor); break;
        case 'remind_confirmation': result = await service.remindConfirmation(input, actor); break;
        case 'create_change_proposal': result = await service.createChangeProposal(input, actor); break;
        case 'create_confirmed_change_proposal':
          if(typeof input.preview_token!=='string'||!input.preview_token)throw Error('invalid_confirmation');
          result = await service.createChangeProposal(input, actor); break;
        case 'record_change_agreement': result = await service.recordChangeAgreement(input, actor); break;
        case 'apply_billing_change': result = await service.applyBillingChange(input, actor); break;
        case 'record_refund': result = await service.recordRefund(input, actor); break;
        case 'record_cancellation_settlement': result = await service.recordCancellationSettlement(input, actor); break;
        case 'composer_preview': result = await service.composerPreview(input, actor); break;
        case 'create_production_e2e_clone': result = await service.createProductionE2eClone(input, actor); break;
        case 'arm_production_e2e_failpoint': result = await service.armProductionE2eFailpoint(input, actor); break;
        case 'reconcile_production_e2e_unknown': result = await service.reconcileProductionE2eUnknown(input, actor); break;
        case 'production_e2e_recovery_preview': result = await service.productionE2eRecoveryPreview(input, actor); break;
        case 'recover_production_e2e_delivery': result = await service.recoverProductionE2eDelivery(input, actor); break;
        case 'archive_production_e2e_case': result = await service.archiveProductionE2eCase(input, actor); break;
      }
      return json(200, { ok: true, result });
    } catch (error) {
      const code = String(error?.message || '');
      if (code === 'contract_operations_paused') return json(503, { ok: false, code });
      const allowed = SAFE.has(code);
      return json(code === 'not_authorized' ? 401 : code === 'stale_confirmation_preview' ? 409 : allowed ? 400 : 503, { ok: false, code: allowed ? code : 'service_unavailable' });
    }
  };
}

module.exports = createHandler();
module.exports.createHandler = createHandler;
