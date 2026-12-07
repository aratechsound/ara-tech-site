import {strict as assert} from 'node:assert';
import {caseListGroups,groupDisplay} from '../pa-ui/js/case-list-groups.mjs';

const cases=[{id:'a',event_name:'JC',event_date:'2026-12-12',event_time:'23:00–翌01:00'}, {id:'b',event_name:'未定'}, {id:'c',event_name:'別案件',event_date:'2026-12-12'}];
const appointments=[{inquiry_id:'a',appointment_date:'2026-12-11',title:'前日リハ',start_time:'13:00:00',end_time:'17:30:00'}, {inquiry_id:'a',appointment_date:'2026-12-12',title:'当日リハ',start_time:'08:00:00',end_time:'12:30:00'}];
const rows=caseListGroups(cases,appointments);
assert.deepEqual(rows.map(r=>[r.case.id,r.date]),[['a','2026-12-11'],['a','2026-12-12'],['c','2026-12-12'],['b',null]]);
assert.deepEqual(groupDisplay(rows[0]),{title:'前日リハ',time:'13:00–17:30',summary:''});
assert.deepEqual(groupDisplay(rows[1]),{title:'JC',time:'08:00 / 23:00',summary:'当日リハ・案件本体'});
assert.equal(groupDisplay(rows[2]).time,'時刻未定');
assert.equal(caseListGroups(cases,appointments.slice(0,1)).find(r=>r.case.id==='a'&&r.date==='2026-12-12').entries.length,1);
console.log('PAUI-128 case grouping checks passed');
