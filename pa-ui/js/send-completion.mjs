export function sentReceipt(caseId, result) {
  const messageId = result?.provider_message_id || result?.gmail_message_id;
  const threadId = result?.provider_thread_id || result?.gmail_thread_id;
  const id = /^[A-Za-z0-9_-]{1,256}$/u;
  if (result?.state !== 'sent' || !id.test(messageId || '') || !id.test(threadId || '')) return null;
  return {caseId, messageId, threadId, jobId: result.outbox_id || null, repairPending: result.readback_pending === true};
}

export async function readSentHistory(read, {current, delays = [0, 400, 1100], wait = ms => new Promise(resolve => setTimeout(resolve,ms))}) {
  for (const delay of delays) {
    if (!current()) break;
    if (delay) await wait(delay);
    if (!current()) break;
    try {
      const value = await read();
      if (current()) return value;
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) throw error;
    }
  }
  throw Error('sent_readback_unavailable');
}

export function sentNotice(phase) {
  if (phase === 'ready' || phase === 'sent') return '送信しました。';
  if (phase === 'loading' || phase === 'sent-refreshing') return '送信しました。履歴を更新しています…';
  return '送信済み／履歴の更新待ち';
}
