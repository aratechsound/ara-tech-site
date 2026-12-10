import assert from 'node:assert/strict';
import { checkIntakeRequestSize } from '../pa-ui/js/intake-composer.mjs';

const draft = {
  recipient: 'fixture@example.invalid',
  subject: '送付のご案内',
  body: 'お問い合わせありがとうございます。',
  attachments: Array.from({length: 11}, (_, index) => ({
    filename: `資料${index}.txt`, mime_type: 'text/plain', data: 'eA'
  }))
};
assert.doesNotThrow(() => checkIntakeRequestSize('fixture', draft, 'preview_content_hearing'));
assert.doesNotThrow(() => checkIntakeRequestSize('fixture', draft, 'send_content_hearing_confirmed', 'token'));

const large = {...draft, attachments: [{filename: '資料.pdf', mime_type: 'application/pdf', data: 'A'.repeat(4_399_900)}]};
assert.throws(() => checkIntakeRequestSize('fixture', large, 'preview_content_hearing'), /intake_request_too_large/);
const tokenOverhead = {...draft, body: 'あ'.repeat(20_000), attachments: [{filename: '資料.pdf', mime_type: 'application/pdf', data: 'A'.repeat(4_339_500)}]};
assert.doesNotThrow(() => checkIntakeRequestSize('fixture', tokenOverhead, 'preview_content_hearing'));
assert.throws(() => checkIntakeRequestSize('fixture', tokenOverhead, 'send_content_hearing_confirmed', 'x'.repeat(500)), /intake_request_too_large/);
console.log('PAUI-132 intake request byte limit PASS');
