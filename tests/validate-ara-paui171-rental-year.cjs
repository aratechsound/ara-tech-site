const assert = require('node:assert/strict');
const {deriveRentalDatesFromEvent,estimateRentalDates} = require('../api/_pa-estimate-amount.cjs');

const period = text => estimateRentalDates([`レンタル期間: ${text}`]);
const derive = (text, eventDate) => deriveRentalDatesFromEvent(period(text),eventDate);

for (const eventDate of ['2026-12-25','2026-12-26','2026-12-28']) {
    assert.deepEqual(derive('12/25〜12/28',eventDate),{start:'2026-12-25',end:'2026-12-28'});
}
assert.deepEqual(derive('12/30〜1/3','2027-01-01'),{start:'2026-12-30',end:'2027-01-03'});
assert.deepEqual(derive('2/29〜3/1','2028-03-01'),{start:'2028-02-29',end:'2028-03-01'});
assert.equal(derive('2/29〜3/1','2027-03-01'),null);
assert.equal(derive('12/25〜12/28','2026-12-29'),null);
assert.equal(derive('12/25〜12/28','2026-02-29'),null);
assert.equal(derive('12/25〜12/28',''),null);
assert.equal(derive('2026/12/25〜12/28','2026-12-26'),null);
assert.equal(derive('2026/12/25〜2026/12/28','2026-12-26'),null);
assert.equal(deriveRentalDatesFromEvent(estimateRentalDates([
    'レンタル期間: 12/25〜12/28','レンタル期間: 12/24〜12/28'
]),'2026-12-26'),null);
assert.deepEqual(estimateRentalDates(['レンタル期間: 2026/12/25〜12/28'],{end:2026}),{
    status:'ready',start:'2026-12-25',end:'2026-12-28'
});
