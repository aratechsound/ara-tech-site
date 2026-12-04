export const PAYMENT_METHOD_LABELS = Object.freeze({
    bank_transfer: "銀行振込",
    cash: "現金",
    other: "その他"
});

export function billingPayments({ payments = [], adjustments = [] }, billing = null) {
    const billingId = billing?.id ?? null;
    const records = payments.filter(payment => (payment.billing_id ?? null) === billingId);
    const recordIds = new Set(records.map(payment => payment.id));
    const corrections = adjustments.filter(adjustment => (billingId !== null && adjustment.billing_id === billingId)
        || (adjustment.billing_id == null && recordIds.has(adjustment.payment_id)));
    const total = records.reduce((value,payment)=>value+Math.round(Number(payment.amount_minor ?? payment.amount)),0)
        + corrections.reduce((value,adjustment)=>value+Number(adjustment.delta_minor),0);
    return {records,corrections,total,balance:billing?Number(billing.amount_minor)-total:null};
}
