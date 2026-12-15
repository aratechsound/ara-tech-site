import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import inquiryApi from '../api/pa-inquiry.js';
import { inquiryFormSections } from '../pa-ui/js/model.mjs';

const baseline = {
  submission_key:randomUUID(), form_source:'direct', event_date:'2026-12-18', time_undecided:'未定',
  event_name:'合成の催事名', venue_name:'検証会場', venue_address:'検証住所', venue_type:'屋内',
  expected_attendance:'21〜50名', event_overview:'第一段落。\n\n長い説明の末尾。',
  event_status:'検討中', requested_services:['PA・音響'], organizer_type:'個人', organizer_name:'検証主催者',
  organizer_email:'organizer@example.invalid', organizer_phone:'0000000000', requester_relation:'主催者本人',
  requester_authority:'ある', contact_source:'organizer', preferred_contact_method:'メール', payer_source:'contact',
  confirmation_consent:'同意する', website:''
};
const displayed = form => {
  const fields = inquiryFormSections(form).flatMap(section=>section.fields);
  assert.equal(new Set(fields.map(field=>field.key)).size,35);
  assert.deepEqual(fields.map(field=>field.key).sort(),Object.keys(form).sort());
  return Object.fromEntries(fields.map(field=>[field.key,field.value]));
};

const individual = displayed(inquiryApi.normalizeInquiry(baseline).first_form_data);
assert.equal(individual.organizer_representative,'対象外');
assert.equal(individual.contact_source,'主催者と同じ');
assert.equal(individual.payer_source,'連絡窓口担当者と同じ');
assert.equal(individual.event_time,'未定');
assert.equal(individual.event_overview,baseline.event_overview);
assert.equal(individual.confirmation_consent,'同意あり');

const separate = displayed(inquiryApi.normalizeInquiry({...baseline,submission_key:randomUUID(),
  organizer_type:'団体・事業者', organizer_name:'検証団体名', organizer_representative:'検証代表者',
  requester_relation:'その他', requester_relation_other:'委託担当', requester_name:'検証依頼者', requester_organization:'検証委託先',
  contact_source:'other', contact_name:'検証連絡担当', contact_phone:'0000000001', contact_email:'contact@example.invalid',
  payer_source:'other', payer_name:'検証支払担当', payer_organization:'検証請求先', payer_email:'payer@example.invalid',
  payer_phone:'0000000002', invoice_name:'請求書名義、テスト'}).first_form_data);
assert.equal(separate.requester_relation,'その他（委託担当）');
assert.equal(separate.contact_name,'検証連絡担当');
assert.equal(separate.payer_name,'検証支払担当');
assert.equal(separate.invoice_name,'請求書名義、テスト');

const historical = inquiryFormSections({event_name:'旧申込',questions:''}).flatMap(section=>section.fields);
assert.equal(historical.find(field=>field.key==='contact_email').value,'未取得');
assert.equal(historical.find(field=>field.key==='questions').value,'未記入');
for(const organization of ['個人','団体・事業者'])for(const relation of ['主催者本人','その他'])
  for(const contact of ['organizer','requester','other'])for(const payer of ['organizer','requester','contact','other']){
    const group=organization==='団体・事業者',self=relation==='主催者本人';
    const input={...baseline,submission_key:randomUUID(),organizer_type:organization,organizer_name:'合成主催者',
      organizer_representative:group?'合成代表者':'',requester_relation:relation,requester_relation_other:self?'':'合成代理',
      requester_name:self?'':'合成依頼者',requester_organization:self?'':'合成依頼先',contact_source:contact,
      contact_name:'合成連絡担当',contact_email:'contact@example.invalid',contact_phone:'0000000001',payer_source:payer,
      payer_name:payer==='other'?'合成支払担当':'',payer_organization:payer==='other'?'合成請求先':'',
      payer_email:payer==='other'?'payer@example.invalid':'',payer_phone:'',invoice_name:payer==='other'?'合成請求名義':''};
    const values=displayed(inquiryApi.normalizeInquiry(input).first_form_data);
    const organizerContact=group?'合成代表者':'合成主催者',requesterContact=self?organizerContact:'合成依頼者';
    assert.equal(values.organizer_representative,group?'合成代表者':'対象外');
    assert.equal(values.requester_name,requesterContact);
    assert.equal(values.contact_name,contact==='organizer'?organizerContact:contact==='requester'?requesterContact:'合成連絡担当');
    assert.equal(values.contact_source,{organizer:'主催者と同じ',requester:'依頼者と同じ',other:'別の担当者'}[contact]);
    assert.equal(values.payer_source,{organizer:'主催者と同じ',requester:'依頼者と同じ',contact:'連絡窓口担当者と同じ',other:'その他'}[payer]);
    assert.equal(values.payer_name,payer==='other'?'合成支払担当':'未記入');
    assert.equal(values.invoice_name,payer==='other'?'合成請求名義':'未記入');
  }
console.log('PAUI-114 isolated normalization matrix: 48 organizer/requester/contact/payer combinations PASS.');
console.log('PAUI-114 intake overview: normalized 35-key contract, individual/organization, proxy, separate contact/billing, and original text PASS.');
