const assert=require('node:assert/strict');
const {boundQuoteScope,customerServiceSummary,normalizeDisplayText}=require('../api/_pa-contract-pdf.cjs');
const {estimateRentalPeriod}=require('../api/_pa-estimate-amount.cjs');

assert.equal(estimateRentalPeriod(['   レンタル期間：12/25～12/28     〒730-0047']), '12月25日〜12月28日');
assert.equal(estimateRentalPeriod(['レンタル期間：１２月２５日〜１２月２８日']), '12月25日〜12月28日');
assert.equal(estimateRentalPeriod(['返却日 12/27']), null);
assert.equal(estimateRentalPeriod(['レンタル期間：12/25～12/28','レンタル期間：12/25～12/27']), null);
assert.equal(estimateRentalPeriod(['レンタル期間：12/25～13/28']), null);
assert.equal(estimateRentalPeriod(['レンタル期間：調整中']), null);
const quoteScope={source:'bound_estimate',sha256:'a'.repeat(64),rental_period:'12月25日〜12月28日'};
assert.deepEqual(boundQuoteScope({estimate:{sha256:quoteScope.sha256},customer_acknowledgement:{quote_scope:quoteScope}}),quoteScope);
assert.equal(boundQuoteScope({estimate:{sha256:'b'.repeat(64)},customer_acknowledgement:{quote_scope:quoteScope}}),null);
assert.equal(boundQuoteScope({estimate:{sha256:quoteScope.sha256}}),null);

const expected='PA・音響・電源対応';
assert.equal(customerServiceSummary({requested_services:['PA・音響','電源・発電機']}),expected);
assert.equal(customerServiceSummary({service_scope:'希望業務：PA・音響、電源・発電機\n開催概要：ダンス、神楽など\n神楽：切替指示あり'}),expected);
assert.equal(customerServiceSummary({service_scope:'PA・音響・電源対応'}),expected);
assert.equal(customerServiceSummary({service_scope:'希望業務：PA・音響\r\n開催概要：長い内部メモ'}),'PA・音響');
assert.equal(customerServiceSummary({service_scope:'開催概要：内部情報\n質問：詳細'}),'対象見積書記載の業務');
assert.equal(normalizeDisplayText('PA・音響\u000b□\ufffd\u2028電源対応'),'PA・音響 電源対応');

for(const value of [
 customerServiceSummary({requested_services:['PA・音響','電源・発電機']}),
 customerServiceSummary({service_scope:'希望業務：PA・音響、電源・発電機\n開催概要：ダンス、神楽など'})
]){
 assert(!/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ufffd\u25a0\u25a1]/u.test(value));
 assert(!value.includes('開催概要'));
}

console.log('PA-EST-005A receipt service summary checks passed');
