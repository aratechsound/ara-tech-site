'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setup, MODE } = require('./validate-pam-025-direct-confirmation.cjs');

async function main() {
  global.fetch = async () => { throw Error('LIVE_NETWORK_FORBIDDEN'); };
  const f = await setup();
  try {
    await f.db.exec(fs.readFileSync(path.join(__dirname, '../supabase/migrations/20261211090000_paui132_confirmation_attachments.sql'), 'utf8'));
    await f.createEstimate();
    const preview = await f.service.confirmationPreview({ case_id: f.inquiryId, confirmation_mode: MODE }, f.actor);
    const issued = await f.service.issueConfirmation({ case_id: f.inquiryId, confirmation_mode: MODE,
      preview_fingerprint: preview.fingerprint, operation_id: crypto.randomUUID() }, f.actor);
    const files = ['first', 'second'].map(value => { const bytes = Buffer.from(value); return {
      filename: '資料.txt', mime_type: 'text/plain', size: bytes.length,
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'), data: bytes.toString('base64')
    }; });
    // Fixture-only setup until the new issuance RPC writes the immutable manifest.
    await f.db.exec('alter table public.pa_commercial_outbox disable trigger user');
    try {
      await f.db.query("update public.pa_commercial_outbox set reply_binding=reply_binding || jsonb_build_object('paui132_reference_attachments',$2::jsonb) where id=$1",
        [issued.outbox_id, JSON.stringify(files.map(({ data, ...manifest }) => manifest))]);
    } finally { await f.db.exec('alter table public.pa_commercial_outbox enable trigger user'); }
    const store = items => f.db.query('select public.paui132_store_confirmation_attachments($1,$2,$3,$4::jsonb) n',
      [f.actor.id, f.inquiryId, issued.outbox_id, JSON.stringify(items)]);
    await assert.rejects(f.db.query("update public.pa_commercial_outbox set state='processing' where id=$1", [issued.outbox_id]), /document_identity_mismatch/u);
    const altered = files.map(item => ({...item}));
    altered[1].data = Buffer.from('tamper').toString('base64');
    await assert.rejects(store(altered));
    assert.equal((await f.db.query('select count(*)::int n from public.paui132_confirmation_attachments')).rows[0].n, 0, 'a failure on the second file rolls back the first');
    assert.equal((await store(files)).rows[0].n, 2);
    await assert.rejects(store(files));
    const insert = async (position, bytes, { caseId = f.inquiryId, hash = crypto.createHash('sha256').update(bytes).digest('hex') } = {}) =>
      f.db.query('insert into public.paui132_confirmation_attachments(outbox_id,inquiry_id,position,filename,mime_type,content,sha256) values($1,$2,$3,$4,$5,$6,$7)',
        [issued.outbox_id, caseId, position, '資料.txt', 'text/plain', bytes, hash]);
    const rows = (await f.db.query('select position,filename,content from public.paui132_confirmation_attachments where outbox_id=$1 order by position', [issued.outbox_id])).rows;
    assert.deepEqual(rows.map(row => row.position), [0, 1]);
    assert.deepEqual(rows.map(row => row.filename), ['資料.txt', '資料.txt']);
    assert.notDeepEqual(rows[0].content, rows[1].content);
    await assert.rejects(insert(2, Buffer.from('wrong case'), { caseId: f.otherId }));
    await assert.rejects(insert(2, Buffer.from('wrong hash'), { hash: '0'.repeat(64) }));
    await assert.rejects(f.db.query('update public.paui132_confirmation_attachments set filename=$1 where outbox_id=$2', ['changed.txt', issued.outbox_id]));
    await assert.rejects(f.db.query('delete from public.paui132_confirmation_attachments where outbox_id=$1', [issued.outbox_id]));
    const grants = (await f.db.query("select has_table_privilege('authenticated','public.paui132_confirmation_attachments','SELECT') as allowed")).rows[0];
    assert.equal(grants.allowed, false);
    assert.equal(f.state.sendCount, 0);
    console.log('PAUI-132 attachment storage: PASS');
  } finally { await f.db.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
