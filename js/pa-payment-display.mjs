export const PAYMENT_METHOD_LABELS = Object.freeze({
    bank_transfer: "銀行振込",
    cash: "現金",
    other: "その他"
});

export function billingPayments({ payments = [], adjustments = [], billing_adjustments = [], refunds = [], cancellation_settlement = null }, billing = null) {
    const billingId = billing?.id ?? null;
    const records = payments.filter(payment => (payment.billing_id ?? null) === billingId);
    const recordIds = new Set(records.map(payment => payment.id));
    const corrections = adjustments.filter(adjustment => (billingId !== null && adjustment.billing_id === billingId)
        || (adjustment.billing_id == null && recordIds.has(adjustment.payment_id)));
    const refundRecords = billing ? refunds.filter(item=>item.billing_id===billingId) : [];
    const refunded = refundRecords.reduce((sum,item)=>sum+Number(item.amount_minor),0);
    const total = records.reduce((value,payment)=>value+Math.round(Number(payment.amount_minor ?? payment.amount)),0)
        + corrections.reduce((value,adjustment)=>value+Number(adjustment.delta_minor),0)-refunded;
    const billingChanges = billing ? billing_adjustments.filter(item=>item.billing_id===billingId) : [];
    const cancellationDelta = billing && cancellation_settlement?.billing_id===billingId ? Number(cancellation_settlement.billing_delta_minor) : 0;
    const effectiveAmount = billing ? Number(billing.amount_minor)+billingChanges.reduce((sum,item)=>sum+Number(item.delta_minor),0)+cancellationDelta : null;
    return {records,corrections,refundRecords,refunded,billingChanges,cancellationDelta,effectiveAmount,total,balance:billing?effectiveAmount-total:null};
}
