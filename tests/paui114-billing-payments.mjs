import assert from 'node:assert/strict';
import { billingPayments, PAYMENT_METHOD_LABELS } from '../js/pa-payment-display.mjs';

const payments = [
    {id:'bound-prepayment',billing_id:'current',amount_minor:10000,payment_method:'bank_transfer'},
    {id:'partial',billing_id:'current',amount_minor:20000,payment_method:'cash'},
    {id:'historical',billing_id:'old',amount_minor:40000,payment_method:'other'},
    {id:'unbound',billing_id:null,amount_minor:16000,payment_method:'other'}
];
const adjustments = [
    {billing_id:null,payment_id:'bound-prepayment',delta_minor:-1000},
    {billing_id:'current',payment_id:'partial',delta_minor:500},
    {billing_id:'old',payment_id:'historical',delta_minor:-4000},
    {billing_id:null,payment_id:'unbound',delta_minor:2000}
];
const data={payments,adjustments};
const current=billingPayments(data,{id:'current',amount_minor:40000});
assert.deepEqual(current.records.map(record=>record.id),['bound-prepayment','partial']);
assert.equal(current.corrections.length,2);
assert.equal(current.total,29500);
assert.equal(current.balance,10500);
assert.equal(billingPayments(data,{id:'current',amount_minor:25000}).balance,-4500);
assert.equal(billingPayments(data).total,18000);
assert.deepEqual(Object.keys(PAYMENT_METHOD_LABELS).sort(),['bank_transfer','cash','other']);
assert.equal(payments[0].amount_minor,10000);
console.log('PAUI-114 isolated billing ledger: prepayments, adjustments, insufficient/excess and historical scope PASS.');
