const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createFixture } = require('./helpers/ara-case-fixture.cjs');
const mail = require('../api/pa-mail.js');

const recipient = 'fixture@example.invalid';
const confirmedAction = 'send_content_hearing_confirmed';
const attachment = (size, filename = '見積.pdf') => ({
  filename, mime_type: 'application/pdf', data: Buffer.alloc(size, 0x41).toString('base64url')
});

async function request(body, { origin = 'https://ara-tech.cc', token = 'fixture-admin' } = {}) {
  const response = {
    setHeader() {},
    status(status) { this.statusCode = status; return this; },
    json(data) { return { status: this.statusCode, data }; }
  };
  return mail({
    method: 'POST', headers: { host: 'ara-tech.cc', origin, authorization: 'Bearer ' + token },
    socket: { remoteAddress: '127.0.0.1' }, body
  }, response);
}

async function main() {
  const { db, fetchImpl } = await createFixture();
  const originalFetch = global.fetch;
  let providerCalls = 0;
  let failOAuth = false;
  let failGmail = false;
  let loseReceipt = false;
  let afterOAuth;
  const result = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  global.fetch = async (target, options = {}) => {
    const url = new URL(target);
    if (url.hostname === 'fixture.invalid' && url.pathname.endsWith('/consume_rate_limit')) {
      return result([{ allowed: true, remaining: 1, retry_after_seconds: 0, limit: JSON.parse(options.body).p_limit }]);
    }
    if (url.hostname === 'fixture.invalid' && url.pathname.endsWith('/pa_email_deliveries') &&
        options.method === 'PATCH' && loseReceipt) return result({}, 503);
    if (url.hostname === 'oauth2.googleapis.com' && failOAuth) return result({}, 503);
    if (url.hostname === 'oauth2.googleapis.com' && afterOAuth) await afterOAuth();
    if (url.hostname === 'gmail.googleapis.com' && url.pathname.endsWith('/messages/send')) {
      providerCalls++;
      if (failGmail) throw Error('mock provider timeout');
      return result({ id: 'message-' + providerCalls, threadId: 'thread-' + providerCalls });
    }
    return fetchImpl(target, options);
  };
  const newDraft = async (submissionSource = 'public_form') => {
    const id = randomUUID();
    await db.query("insert into pa_inquiries(id,inquiry_number,customer_name,email,case_type,status,submission_source,submission_key) values($1,$2,'Fixture',$3,'PA_EVENT','new',$4,$1)",
      [id, 'PA-FIXTURE-' + id.slice(0, 8), recipient, submissionSource]);
    return { inquiry_id:id, expected_recipient:recipient, subject:'返信', body:'検証用の本文' };
  };
  const confirm = async draft => {
    const response = await request({ ...draft, action:'preview_content_hearing' });
    assert.equal(response.status, 200, response.data.code);
    return { ...draft, action:confirmedAction, confirmation_token:response.data.confirmation_token };
  };
  const assertRejected = async (payload, code, options) => {
    const response = await request(payload, options);
    assert.equal(response.data.ok, false);
    assert.equal(response.data.code, code);
  };
  const rowFor = async draft => (await db.query('select * from pa_email_deliveries where inquiry_id=$1', [draft.inquiry_id])).rows[0];
  try {
    await db.exec("create function auth.role() returns text language sql stable as $$ select 'service_role'::text $$");
    const a = await newDraft();
    const b = await newDraft();
    const valid = attachment(1024 * 1024);
    const draft = { ...a, attachments:[valid] };
    const preview = await request(JSON.stringify({ ...draft, action:'preview_content_hearing' }));
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.data.attachments, [{ filename:valid.filename, mime_type:'application/pdf', size:1024 * 1024 }]);
    assert.equal(await rowFor(a), undefined);
    const send = { ...draft, action:confirmedAction, confirmation_token:preview.data.confirmation_token };
    const smallAttachedSend = await confirm({ ...a, attachments:[attachment(8)] });
    await assertRejected({ ...smallAttachedSend, action:'send_content_hearing' }, 'invalid_reply_attachment');

    await assertRejected({ ...send, attachments:undefined }, 'invalid_confirmation');
    await assertRejected({ ...send, attachments:[{ ...valid, data:'QQ' }] }, 'invalid_confirmation');
    await assertRejected({ ...send, subject:'件名を変更' }, 'invalid_confirmation');
    await assertRejected({ ...send, body:'本文を変更' }, 'invalid_confirmation');
    await assertRejected({ ...send, inquiry_id:b.inquiry_id }, 'invalid_confirmation');
    await assertRejected({ ...send, expected_recipient:'foreign@example.invalid' }, 'follow_up_recipient_changed');
    await assertRejected({ ...send, confirmation_token:undefined }, 'invalid_confirmation');
    await assertRejected(send, 'invalid_origin', { origin:'https://foreign.invalid' });
    await assertRejected(send, 'not_authorized', { token:'fixture-nonadmin' });
    assert.equal(providerCalls, 0);
    assert.equal(await rowFor(a), undefined);
    assert.equal(await rowFor(b), undefined);

    const previewAction = { ...a, action:'preview_content_hearing' };
    await assertRejected({ ...previewAction, attachments:[{ ...valid, data:'A==' }] }, 'invalid_reply_attachment');
    const manyResponse = await request({ ...previewAction, attachments:Array(11).fill(attachment(1)) });
    assert.equal(manyResponse.data.attachments.length, 11);
    const max = attachment(3 * 1024 * 1024);
    const limitResponse = await request({ ...previewAction, attachments:[max] });
    assert.equal(limitResponse.data.attachments[0].size, 3 * 1024 * 1024);
    await assertRejected({ ...previewAction, attachments:[max, attachment(1)] }, 'reply_attachments_too_large');
    await assertRejected({ ...previewAction, attachments:[max], extra:'x'.repeat(300000) }, 'invalid_input');
    await assertRejected({ ...send, action:'send_schedule' }, 'invalid_input');
    await assertRejected(JSON.stringify({ action:'send_schedule' }) + ' '.repeat(32000), 'invalid_input');

    const results = await Promise.all([request(send), request(send)]);
    assert.deepEqual(results.map(response => response.status).sort(), [200,409]);
    const stored = await rowFor(a);
    assert.equal(stored.status, 'sent');
    assert.equal(stored.gmail_message_id, 'message-1');
    assert.equal(stored.gmail_thread_id, 'thread-1');
    assert.equal(results.find(response => response.status === 200).data.case_state.result_status, 'waiting_customer_reply');
    assert.equal(JSON.stringify(stored).includes(valid.data.slice(0, 128)), false);
    assert.equal(providerCalls, 1);

    failGmail = true;
    const attachedUnknown = { ...b, attachments:[attachment(8)] };
    assert.equal((await request(await confirm(attachedUnknown))).data.delivery.status, 'unknown');
    const unknown = await rowFor(b);
    await assertRejected({ action:'retry', inquiry_id:b.inquiry_id, delivery_id:unknown.id }, 'retry_not_allowed');
    await assertRejected(await confirm(attachedUnknown), 'send_already_attempted');
    assert.equal(providerCalls, 2);
    failGmail = false;

    const attachedFailure = { ...await newDraft(), attachments:[attachment(8)] };
    failOAuth = true;
    await assertRejected(await confirm(attachedFailure), 'content_hearing_prepare_failed');
    assert.equal(await rowFor(attachedFailure), undefined, 'old retry code cannot recover an unclaimed row');
    assert.equal(providerCalls, 2);
    failOAuth = false;

    afterOAuth = () => db.query('update pa_inquiries set email=$2 where id=$1',
      [attachedFailure.inquiry_id, 'new-fixture@example.invalid']);
    await assertRejected(await confirm(attachedFailure), 'follow_up_recipient_changed');
    assert.equal(await rowFor(attachedFailure), undefined);
    assert.equal(providerCalls, 2);
    afterOAuth = undefined;

    const noReceipt = await confirm(await newDraft());
    loseReceipt = true;
    assert.equal((await request(noReceipt)).status, 503);
    loseReceipt = false;
    assert.equal((await rowFor(noReceipt)).status, 'sending');
    await assertRejected(noReceipt, 'send_already_attempted');
    assert.equal(providerCalls, 3);

    const legacy = { ...await newDraft('manual'), legacy:true };
    assert.equal((await request(await confirm(legacy))).data.delivery.status, 'sent');
    assert.equal(providerCalls, 4);
    console.log('PAUI-112 API PASS: proof binding, limits, one dispatch, safe retries, receipt loss and legacy path. Real Gmail sends: 0.');
  } finally {
    global.fetch = originalFetch;
    await db.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
