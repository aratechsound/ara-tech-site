'use strict';
const {createCipheriv, createDecipheriv, randomBytes} = require('node:crypto');
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/u;
const HEX_SECRET = /^[a-f0-9]{64}$/u;
const ENVELOPE = /^v1\.([A-Za-z0-9_-]{1,32})\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{22})$/u;

function keyFor(id) {
  try {
    if (!KEY_ID.test(id || '')) throw Error();
    const keys = JSON.parse(process.env.PA_STAFF_LINK_KEYRING_JSON || '{}');
    const key = Object.hasOwn(keys, id) ? keys[id] : '';
    if (typeof key !== 'string' || !HEX_SECRET.test(key)) throw Error();
    return Buffer.from(key, 'hex');
  } catch {
    throw Error('staff_url_unavailable');
  }
}

const context = (caseId, grade, tokenHash) => Buffer.from(JSON.stringify(['PA_STAFF_LINK_V1', caseId, grade, tokenHash]), 'utf8');

function seal(secret, caseId, grade, tokenHash) {
  const id = process.env.PA_STAFF_LINK_ACTIVE_KEY_ID;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFor(id), iv, {authTagLength: 16});
  cipher.setAAD(context(caseId, grade, tokenHash));
  const encrypted = Buffer.concat([cipher.update(Buffer.from(secret, 'hex')), cipher.final()]);
  return ['v1', id, iv.toString('base64url'), encrypted.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
}

function unseal(envelope, caseId, grade, tokenHash) {
  try {
    const [, id, nonce, payload, tag] = ENVELOPE.exec(envelope);
    const decipher = createDecipheriv('aes-256-gcm', keyFor(id), Buffer.from(nonce, 'base64url'), {authTagLength: 16});
    decipher.setAAD(context(caseId, grade, tokenHash));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(payload, 'base64url')), decipher.final()]).toString('hex');
  } catch {
    throw Error('staff_url_unavailable');
  }
}

module.exports = {seal, unseal};
