import assert from 'node:assert/strict';
import { createMailDraftStore, remainingDraftAttachments } from '../pa-ui/js/mail-drafts.mjs';

const values = new Map();
const storage = {
  getItem:key=>values.get(key),
  setItem:(key,value)=>values.set(key,value),
  removeItem:key=>values.delete(key)
};
const file = {filename:'内訳.pdf', mime_type:'application/pdf', size:3, data:'YWJj'};
const draft = {
  subject:'確認の件', body:'下書きの本文', cc:'cc@example.invalid', attachments:[file, {...file}],
  missingAttachments:[], confirmation_token:'never-store', preview:{html:'never-store'}
};
const store = createMailDraftStore(storage);
const original = store.forCase('owner-a','case-1','reply');
assert.equal(original.save(draft), true);
assert.strictEqual(original.read().attachments[0], file);
assert.equal(store.forCase('owner-b','case-1','reply').read(), null);
assert.equal(store.forCase('owner-a','case-2','reply').read(), null);
assert.equal(store.forCase('owner-a','case-1','intake').read(), null);
assert.doesNotMatch([...values.values()][0], /never-store|YWJj|confirmation_token/);
store.forgetFiles();
const restored = original.read();
assert.equal(restored.body, draft.body);
assert.equal(restored.cc, draft.cc);
assert.deepEqual(restored.attachments, []);
assert.equal(restored.missingAttachments.length, 2);
assert.equal(remainingDraftAttachments(restored.missingAttachments,[file]).length, 1);
assert.equal(remainingDraftAttachments(restored.missingAttachments,[{...file,size:4}]).length, 2);
const many = {...draft, attachments:Array.from({length:11},(_,index)=>({...file,filename:`資料${index}.pdf`}))};
assert.equal(original.save(many),true);
store.forgetFiles();
assert.equal(original.read().missingAttachments.length,11);
assert.deepEqual(original.read().attachments,[]);
original.clear();
assert.equal(createMailDraftStore(storage).forCase('owner-a','case-1','reply').read(),null);
const unavailable = createMailDraftStore({setItem(){throw Error('quota');}}).forCase('owner-a','case-1','reply');
assert.equal(unavailable.save(draft),false);
assert.equal(unavailable.read().body,draft.body);
console.log('PAUI-114 draft store: owner, case and form isolation, verified file-state handling, discard and quota fallback PASS.');
