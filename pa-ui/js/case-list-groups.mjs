import {eventDate} from './model.mjs';

export const startTime = entry => String(entry.time || '').match(/(?:^|\D)([01]\d|2[0-3]):([0-5]\d)/)?.slice(1).join(':') || '';
export function groupDisplay(group) {
  // An undated time on the parent adds no schedule detail when appointments
  // already describe the day. Keep the parent row when it is the only entry.
  const detailed = group.entries.filter(entry => !entry.event || startTime(entry));
  const entries = detailed.length ? detailed : group.entries;
  const title = entries.length === 1 ? entries[0].title : (group.case.event_name || 'イベント名未設定');
  const times = [...new Set(entries.map(startTime).filter(Boolean))];
  const single = entries[0];
  const time = entries.length === 1 ? (single.event ? single.time : single.time && single.end ? `${single.time.slice(0,5)}–${single.end.slice(0,5)}` : single.time ? `${single.time.slice(0,5)}〜` : single.end ? `終了 ${single.end.slice(0,5)}` : '') || '時刻未定' : times.join(' / ') || '時刻未定';
  const summary = entries.length > 1 ? [...new Set(entries.map(entry => entry.event ? '開催' : entry.title))].join('・') : '';
  return {title,time,summary};
}

// Derive display rows without changing the underlying case or appointment data.
export function caseListGroups(cases, appointments) {
  const groups = new Map();
  const add = (item, day, entry) => {
    const key = `${item.id}\u0000${day || ''}`;
    if (!groups.has(key)) groups.set(key, {case: item, date: day || null, entries: []});
    groups.get(key).entries.push(entry);
  };
  const byId = new Map(cases.map(item => [item.id, item]));
  for (const item of cases) {
    const day = eventDate(item);
    const time = item.progress?.confirmed_event_time || item.event_time || '';
    add(item, day, {title: item.event_name || '案件', time, event: true});
  }
  for (const row of appointments) {
    const item = byId.get(row.inquiry_id);
    if (!item || !row.appointment_date) continue;
    add(item, row.appointment_date, {title: row.title || '予定', time: row.start_time || '', end: row.end_time || '', event: false});
  }
  return [...groups.values()].map(group => {
    group.entries.sort((a, b) => (startTime(a) || '99:99').localeCompare(startTime(b) || '99:99'));
    group.firstTime = group.entries.map(startTime).find(Boolean) || '';
    return group;
  }).sort((a,b) => (a.date || '9999-99-99').localeCompare(b.date || '9999-99-99') || (a.firstTime || '99:99').localeCompare(b.firstTime || '99:99') || String(a.case.id).localeCompare(String(b.case.id)));
}
