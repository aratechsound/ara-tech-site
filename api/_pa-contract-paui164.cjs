'use strict';

const {createHash} = require('node:crypto');
const {paymentDeadline, cancellationBands} = require('./_pa-contract-calendar.cjs');
const originals = require('./_pa-contract-paui164-originals.json');

const CONTRACT_TITLES = Object.freeze({
  PA_EVENT: '正式受注確認書',
  EQUIPMENT_RENTAL: '機材レンタル契約確認書'
});

function allowsOrderConfirmation(inquiry) {
  return Boolean(inquiry && (!Object.hasOwn(inquiry, 'case_type') || Object.hasOwn(originals, inquiry.case_type)));
}

function confirmationTerms(contractType, dates, approvedPayment) {
  if (!Object.hasOwn(originals, contractType)) throw Error('contract_type_required');
  const original = originals[contractType];
  if (createHash('sha256').update(original.text, 'utf8').digest('hex') !== original.sha256) {
    throw Error('contract_terms_identity_mismatch');
  }
  const rental = contractType === 'EQUIPMENT_RENTAL';
  const start = dates.start;
  const end = dates.end;
  if (!start || !end || start > end) throw Error('contract_dates_incomplete');
  const bands = cancellationBands(start);
  const exactDue = approvedPayment?.due_date;
  let payment;
  if (exactDue) {
    const date = new Date(`${exactDue}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(exactDue) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== exactDue) {
      throw Error('invalid_payment_date');
    }
    payment = {payment_due_date: exactDue, payment_due_basis: 'approved_exact_date'};
  } else {
    payment = paymentDeadline(end);
  }
  const sections = [...original.text.matchAll(/^(第\d+条｜[^\n]+)\n\n([\s\S]*?)(?=\n\n第\d+条｜|\n(?![\s\S]))/gmu)]
    .map(([, title, text]) => ({title, text}));
  const cancellationArticle = sections[1];
  const paymentArticle = sections[rental ? 6 : 4];
  return {
    ...payment,
    contract_type: contractType,
    confirmation_title: CONTRACT_TITLES[contractType],
    terms_title: original.title,
    terms_version: original.version,
    terms_sha256: original.sha256,
    terms_text: original.text,
    presentation_version: 6,
    cancellation_basis_date: start,
    payment_basis_date: end,
    payment_due_basis: approvedPayment?.due_date ? payment.payment_due_basis
      : rental ? 'rental_end_plus_14_next_bank_day' : payment.payment_due_basis,
    ...(approvedPayment && {payment_approval: approvedPayment}),
    payment_summary: approvedPayment?.text || (rental ? 'レンタル終了日から14日以内' : 'イベント終了日から14日以内'),
    payment_terms: paymentArticle.text,
    cancellation_terms: cancellationArticle.text,
    cancellation_bands: bands,
    business_terms: original.text,
    other_terms_sections: sections
  };
}

module.exports = {allowsOrderConfirmation, confirmationTerms};
