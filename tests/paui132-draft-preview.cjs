'use strict';
const assert = require('node:assert/strict');
const { setup } = require('./validate-pam-025-direct-confirmation.cjs');

async function main() {
  global.fetch = async () => { throw Error('LIVE_NETWORK_FORBIDDEN'); };
  const f = await setup();
  try {
    const estimate = await f.createEstimate();
    const before = (await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n;
    const input = { case_id: f.inquiryId, recipient: 'changed@example.invalid', subject: '変更した件名', body: '自由な本文',
      attachments: [{ filename: '参考資料.txt', mime_type: 'text/plain', data: Buffer.from('fixture').toString('base64url') }] };
    const preview = await f.service.confirmationDraftPreview(input, f.actor);
    assert.equal(preview.send_authorized, false);
    assert.equal(preview.recipient, input.recipient);
    assert.equal(preview.subject, input.subject);
    assert.match(preview.body, /自由な本文/u);
    assert.match(preview.body, /確認ページ：発行時に正式URLが入ります/u);
    assert.equal(preview.estimate.id, estimate.id);
    assert.deepEqual(preview.attachments.map(item => item.role), ['estimate', 'reference']);
    assert(!JSON.stringify(preview).includes('confirmation_token'));
    const changed = await f.service.confirmationDraftPreview({ ...input, body: '別の本文' }, f.actor);
    assert.notEqual(changed.fingerprint, preview.fingerprint);
    await assert.rejects(f.service.confirmationDraftPreview({ ...input, case_id: f.otherId }, f.actor));
    await assert.rejects(f.service.issueDirectConfirmationAndSend({ case_id: f.inquiryId, confirmation_mode: 'DIRECT_CONFIRM_WITH_ESTIMATE',
      preview_fingerprint: preview.fingerprint, operation_id: require('node:crypto').randomUUID() }, f.actor), /stale_confirmation_preview/u);
    await f.db.query('delete from pa_gmail_thread_links where inquiry_id=$1', [f.inquiryId]);
    await f.db.query("update pa_inquiries set email=null where id=$1", [f.inquiryId]);
    const noThread = await f.service.confirmationDraftPreview(input, f.actor);
    assert.equal(noThread.recipient, 'changed@example.invalid');
    assert.equal(noThread.send_authorized, false);
    assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n, before);
    assert.equal(f.state.sendCount, 0);
    console.log('PAUI-132 read-only draft preview: PASS');
  } finally { await f.db.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
