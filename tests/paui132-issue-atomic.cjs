'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setup, MODE } = require('./validate-pam-025-direct-confirmation.cjs');
const { createService } = require('../api/_pa-commercial.cjs');

async function main() {
  global.fetch = async () => { throw Error('LIVE_NETWORK_FORBIDDEN'); };
  const f = await setup();
  try {
    for (const name of ['20261211090000_paui132_confirmation_attachments.sql', '20261211091000_paui132_issue_confirmation.sql'])
      await f.db.exec(fs.readFileSync(path.join(__dirname, '../supabase/migrations', name), 'utf8'));
    await f.createEstimate();
    const bytes = Buffer.from('reference fixture');
    const item = {filename:'資料.txt',mime_type:'text/plain',size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),data:bytes.toString('base64')};
    const fetchImpl = async (url, options = {}) => {
      if (!new URL(url).pathname.endsWith('/rpc/pa_v5_issue_confirmation')) return f.fetchImpl(url, options);
      const original = JSON.parse(options.body);
      original.p_recipient = 'changed@example.invalid';
      original.p_reply_binding = {...original.p_reply_binding, thread_id:null, delivery_mode:'new_message',
        formal_offer_ids:[],
        paui132_reference_attachments:[{filename:item.filename,mime_type:item.mime_type,size:item.size,sha256:item.sha256}]};
      original.p_files = [item];
      const keys = Object.keys(original);
      const query = `select public.paui132_issue_confirmation(${keys.map((key, i) => `${key} => $${i+1}`).join(',')}) result`;
      const args = keys.map(key => typeof original[key] === 'object' ? JSON.stringify(original[key]) : original[key]);
      const corrupted = structuredClone(original.p_files); corrupted[0].data=Buffer.from('incorrect').toString('base64');
      const bad = [...args]; bad[keys.indexOf('p_files')] = JSON.stringify(corrupted);
      await assert.rejects(f.db.query(query, bad));
      assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers')).rows[0].n, 0);
      assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n, 0);
      const result = (await f.db.query(query, args)).rows[0].result;
      return new Response(JSON.stringify(result), {status:200,headers:{'content-type':'application/json'}});
    };
    const service = createService({fetchImpl});
    const preview = await service.confirmationPreview({case_id:f.inquiryId,confirmation_mode:MODE}, f.actor);
    const result = await service.issueConfirmation({case_id:f.inquiryId,confirmation_mode:MODE,preview_fingerprint:preview.fingerprint,operation_id:crypto.randomUUID()},f.actor);
    const row = (await f.db.query('select x.recipient,o.snapshot,i.email from pa_commercial_outbox x join pa_contract_offers o on o.id=x.aggregate_id join pa_inquiries i on i.id=x.inquiry_id where x.id=$1',[result.outbox_id])).rows[0];
    assert.equal(row.recipient,'changed@example.invalid');
    assert.equal(row.snapshot.recipient,row.recipient);
    assert.equal(row.email,'customer@example.invalid');
    assert.equal((await f.db.query('select count(*)::int n from public.paui132_confirmation_attachments where outbox_id=$1',[result.outbox_id])).rows[0].n,1);
    assert.equal(f.state.sendCount,0);
    console.log('PAUI-132 atomic issue: PASS');
  } finally { await f.db.close(); }
}
main().catch(error => { console.error(error); process.exitCode=1; });
