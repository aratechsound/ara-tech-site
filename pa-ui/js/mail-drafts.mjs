const prefix = 'pa-desk-mail-draft-v1:';
const draftText = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';

const attachmentInfo = file => ({
  filename: file.filename || file.name,
  mime_type: file.mime_type || file.type || 'application/octet-stream',
  size: file.size
});
const validInfo = file => file && typeof file.filename === 'string' && file.filename.length <= 1024
  && typeof file.mime_type === 'string' && file.mime_type.length <= 160
  && Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= 3 * 1024 * 1024;

export function remainingDraftAttachments(missing, selected) {
  const remaining = [...missing];
  for (const file of selected) {
    const info = attachmentInfo(file);
    const index = remaining.findIndex(saved => saved.filename === info.filename
      && saved.size === info.size && saved.mime_type === info.mime_type);
    if (index !== -1) remaining.splice(index, 1);
  }
  return remaining;
}

// Only the draft fields and file labels survive reload. The live file objects
// belong to the signed-in tab and are released when its authentication ends.
export function createMailDraftStore(storage) {
  const drafts = new Map();
  // Notes belong only to the current signed-in draft, never to local storage.
  const notes = new Map();
  return {
    forgetFiles(){ drafts.clear(); notes.clear(); },
    forCase(ownerId, caseId, mode) {
      const key = prefix + [ownerId, caseId, mode].map(encodeURIComponent).join(':');
      const documentKey = key+':reviewed-document';
      const profileKey = key+':contract-profile';
      return {
        readNotes(identity){
          const saved=notes.get(key);
          if(saved?.identity!==identity)notes.delete(key);
          return notes.get(key)?.value||'';
        },
        saveNotes(identity,value){
          if(value.trim())notes.set(key,{identity,value});
          else notes.delete(key);
        },
        contractProfile(){
          try { return JSON.parse(storage?.getItem(profileKey) || 'null'); } catch { return null; }
        },
        saveContractProfile(profile){
          try { storage?.setItem(profileKey,JSON.stringify(profile)); } catch {}
        },
        reviewedDocument(){
          try { return draftText(storage?.getItem(documentKey),64); } catch { return ''; }
        },
        rememberDocument(fingerprint){
          try { storage?.setItem(documentKey,fingerprint); } catch {}
        },
        read(){
          if (drafts.has(key)) return drafts.get(key);
          try {
            const stored = JSON.parse(storage?.getItem(key) || 'null');
            if (!stored || !Array.isArray(stored.files)
              || !stored.files.every(validInfo)) return null;
            return {
              recipient: draftText(stored.recipient, 320), subject: draftText(stored.subject, 240), body: draftText(stored.body, 20000),
              cc: draftText(stored.cc, 10000), documentFingerprint: draftText(stored.documentFingerprint, 64),
              attachments: [], missingAttachments: stored.files, persisted: true
            };
          } catch {
            return null;
          }
        },
        save(draft){
          const files = [...draft.attachments.map(attachmentInfo), ...draft.missingAttachments];
          const saved = {
            recipient:draftText(draft.recipient, 320), subject:draftText(draft.subject, 240), body:draftText(draft.body, 20000),
            cc:draftText(draft.cc, 10000), documentFingerprint: draftText(draft.documentFingerprint, 64), files
          };
          let persisted = false;
          try {
            if (storage && files.every(validInfo)) {
              storage.setItem(key, JSON.stringify(saved));
              persisted = true;
            }
          } catch {
            // The working draft remains usable in memory if browser storage is unavailable.
          }
          drafts.set(key, {...draft, persisted});
          return persisted;
        },
        clear(){
          notes.delete(key);
          drafts.delete(key);
          try { storage?.removeItem(key); storage?.removeItem(documentKey); storage?.removeItem(profileKey); } catch {}
        }
      };
    }
  };
}
