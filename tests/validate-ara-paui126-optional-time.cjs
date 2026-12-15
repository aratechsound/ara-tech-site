'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const root = path.resolve(__dirname, '..');
const caseId = '11111111-1111-4111-8111-111111111111';

async function main() {
  const { appointmentTime, compareAppointmentTimes, caseCalendar } = await import('../pa-ui/js/case-calendar.mjs');
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create table pa_inquiries(id uuid primary key,deleted_at timestamptz); create function is_work_admin() returns boolean language sql as $$select current_setting('test.admin',true)='yes'$$; grant select on pa_inquiries to authenticated;`);
    await db.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261207010000_paui125_case_appointments.sql'), 'utf8'));
    await db.query('insert into pa_inquiries(id) values ($1)', [caseId]);
    const before = (await db.query("insert into pa_case_appointments(inquiry_id,title,appointment_date,start_time,end_time) values ($1,'既存','2026-12-16','09:00','10:00') returning *", [caseId])).rows[0];
    await db.exec(fs.readFileSync(path.join(root, 'supabase/migrations/20261208010000_paui126_optional_appointment_time.sql'), 'utf8'));
    const after = (await db.query('select * from pa_case_appointments where id=$1', [before.id])).rows[0];
    assert.deepEqual(after, before);
    const inputs = [[null,null],['10:00',null],[null,'12:00'],['13:00','14:00']];
    const rows = [];
    for (let i = 0; i < inputs.length; i++) {
      const row = (await db.query('insert into pa_case_appointments(inquiry_id,title,appointment_date,start_time,end_time) values ($1,$2,$3,$4,$5) returning *', [caseId,`予定${i}`,'2026-12-16',...inputs[i]])).rows[0];
      rows.push(row);
      assert.equal(row.start_time, inputs[i][0] && `${inputs[i][0]}:00`);
      assert.equal(row.end_time, inputs[i][1] && `${inputs[i][1]}:00`);
    }
    await assert.rejects(db.query("insert into pa_case_appointments(inquiry_id,title,appointment_date,start_time,end_time) values ($1,'不正','2026-12-16','15:00','14:00')", [caseId]));
    for (const [start,end] of [['08:00','09:00'],['10:00','11:00'],[null,null]]) {
      await db.query('update pa_case_appointments set start_time=$1,end_time=$2 where id=$3', [start,end,rows[0].id]);
      const reread = (await db.query('select start_time,end_time from pa_case_appointments where id=$1', [rows[0].id])).rows[0];
      assert.equal(reread.start_time, start && `${start}:00`);
      assert.equal(reread.end_time, end && `${end}:00`);
    }
    assert.equal(appointmentTime(rows[0]), '時刻未定');
    assert.match(appointmentTime(rows[1]), /10:00/);
    assert.match(appointmentTime(rows[2]), /12:00/);
    assert.match(appointmentTime(rows[3]), /13:00.*14:00/);
    assert.deepEqual([...rows].sort(compareAppointmentTimes).map(x=>x.title), ['予定1','予定3','予定0','予定2']);
    const calendar = caseCalendar([{id:caseId,event_date:'2026-12-20',event_name:'架空案件'}], '2026-12', rows.map(row=>({...row,appointment_date:'2026-12-16'})));
    assert.equal(calendar.entries.get('2026-12-16').length,4);
    await db.exec("set role authenticated; set test.admin='no'");
    assert.equal((await db.query('select * from pa_case_appointments')).rows.length,0);
    await db.exec('reset role; set role anon');
    await assert.rejects(db.query('select * from pa_case_appointments'));
    console.log('PASS PAUI-126 optional appointment times and database isolation');
  } finally { await db.close(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
