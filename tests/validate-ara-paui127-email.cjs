const assert = require('node:assert/strict');
const {buildRawMessage} = require('../api/_pa-mail.cjs');

async function main() {
  const {manualIntakeRequest} = await import('../pa-ui/js/manual-intake.mjs');
  const {saveCaseBasics} = await import('../pa-ui/js/case-basics.mjs');
  const id='11111111-1111-4111-8111-111111111111';
  let inserted;
  const client={from:()=>({insert:row=>({abortSignal:async()=>{inserted=row;return {error:null};}})})};
  const values={customer_name:'架空担当',email:'',case_type:'PA_EVENT',received_at:'2026-12-08T10:00'};
  await manualIntakeRequest(client,{id,values,stillCurrent:()=>true});
  assert.equal(inserted.email,null);
  await assert.rejects(()=>manualIntakeRequest(client,{id,values:{...values,email:'invalid'},stillCurrent:()=>true}),/invalid_manual_intake/);
  await assert.rejects(()=>manualIntakeRequest(client,{id,values:{...values,email:'bad@host'},stillCurrent:()=>true}),/invalid_manual_intake/);
  await assert.rejects(()=>saveCaseBasics(client,{id,revision:1,changes:{email:'invalid'},stillCurrent:()=>true}),/invalid_case_basics/);
  for (const to of ['',null,'invalid','bad@host']) {
    assert.throws(()=>buildRawMessage({to,subject:'test',body:'test',messageType:'customer_receipt',config:{}}),/invalid_header|invalid_recipient/);
  }
  console.log('PASS PAUI-127 input and outgoing recipient guards');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
