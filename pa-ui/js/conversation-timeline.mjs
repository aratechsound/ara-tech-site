const mailId = /^[A-Za-z0-9_-]{1,256}$/;

export function internalNotification(delivery) {
  return delivery.message_type==='internal_new_inquiry'||/_internal$/u.test(delivery.message_type||'');
}

export function deliveryOutcome(delivery) {
  const {status, error_summary: error = ''} = delivery;
  if (/unknown|uncertain|timeout|gmail_send_invalid|supabase_/i.test(error || '')) return '配送結果未確定';
  if (status === 'sent') return '送信済み';
  if (status === 'failed') return '送信失敗';
  return '配送結果未確定';
}

export function deliveryLabel(delivery) {
  if (delivery.message_type === 'customer_receipt') return '受付確認メール';
  if (internalNotification(delivery)) return '内部通知';
  return '業務案内・配送';
}

export function timelineDate(value) {
  if (!Number.isFinite(Date.parse(value))) return '日時未取得';
  return new Date(value).toLocaleString('ja-JP', {timeZone:'Asia/Tokyo',year:'numeric',month:'numeric',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}) + ' JST';
}

export function conversationTimeline(inquiry, messages, deliveries) {
  const rows = new Map();
  for (const message of messages) {
    if (message.inquiry_id !== inquiry.id || !mailId.test(message.gmail_message_id || '')) continue;
    const key = 'mail:' + message.gmail_message_id;
    if (!rows.has(key)) rows.set(key, {
      key, kind: 'mail', message, deliveries: [], at: message.received_at || message.sent_at
    });
  }
  for (const delivery of deliveries) {
    if (delivery.inquiry_id !== inquiry.id || !delivery.id) continue;
    const key = mailId.test(delivery.gmail_message_id || '')
      ? 'mail:' + delivery.gmail_message_id : 'delivery:' + delivery.id;
    if (!rows.has(key)) rows.set(key, {key, kind: 'delivery', deliveries: []});
    const entry = rows.get(key);
    if (!entry.deliveries.some(attempt => attempt.id === delivery.id)) entry.deliveries.push(delivery);
  }
  for (const entry of rows.values()) {
    entry.deliveries.sort((a, b) => deliveryTime(b) - deliveryTime(a) || a.id.localeCompare(b.id));
    if (!entry.at || entry.message?.direction === 'inbound' && entry.deliveries.length) {
      entry.at = deliveryDate(entry.deliveries[0]) || entry.at;
    }
  }
  if (inquiry.submission_source === 'public_form') {
    rows.set('form', {key: 'form', kind: 'form', at: inquiry.received_at || inquiry.created_at});
  }
  return [...rows.values()].sort((a, b) => epoch(b.at) - epoch(a.at) || a.key.localeCompare(b.key));
}

function epoch(value) {
  return Date.parse(value) || 0;
}

export function deliveryDate(delivery) {
  return delivery?.sent_at || delivery?.failed_at || delivery?.requested_at;
}

function deliveryTime(delivery) {
  return epoch(deliveryDate(delivery));
}

export function customerInbound(entry) {
  return entry?.message?.direction === 'inbound' && entry.deliveries.length === 0;
}

export function conversationRole(entry) {
  if (entry.kind==='form') return 'inquiry';
  if (entry.deliveries.some(internalNotification)) return 'internal';
  if (entry.deliveries.some(delivery=>delivery.message_type==='customer_receipt')) return 'receipt';
  return 'conversation';
}

const auditLabels=Object.freeze({
  inquiry_registered:'お問い合わせを受け付け',
  manual_case_created:'案件を登録',
  case_progress_updated:'案件情報を更新',
  case_basics_updated:'案件の基本情報を更新',
  content_hearing_follow_up_sent:'お客様へ初回返信を送信',
  gmail_case_reply_sent:'お客様へ返信を送信',
  case_closed_for_recontact:'対応終了（再連絡で再開）',
  case_reopened_from_reply:'顧客からの再連絡で案件を再開',
  schedule_result_finalized:'日程調整の結果を記録',
  billing_payment_dates_updated:'支払期限と予定日を更新',
  legacy_order_evidence_preserved:'正式受注の照合時に旧工程の証拠を保全',
  payment_confirmed_and_closed:'入金を確認して完了',
  payment_confirmed_and_closed_v5:'入金を確認して完了',
  owner_payment_completion_confirmed:'Ownerの確認で完了',
  case_reopened_v5:'入金訂正のため案件を再開'
});

export const auditLabel=action=>auditLabels[action]||'業務記録';
