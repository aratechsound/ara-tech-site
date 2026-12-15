'use strict';
const assert=require('node:assert/strict');

(async()=>{
  const {sentReceipt,readSentHistory,sentNotice}=await import('../pa-ui/js/send-completion.mjs');
  const {normalizeClock,dateWithWeekday}=await import('../pa-ui/js/date-time-input.mjs');
  const {conversationTimeline}=await import('../pa-ui/js/conversation-timeline.mjs');
  for(const [input,expected] of [['1510','15:10'],['１５１０','15:10'],['9','09:00'],['9:05','09:05'],['00:00','00:00'],['',''],['24:00',null],['1560',null]]){
    assert.equal(normalizeClock(input),expected);
  }
  assert.equal(dateWithWeekday('2026-12-25'),'2026-12-25（金）');
  assert.equal(dateWithWeekday('2026-12-26'),'2026-12-26（土）');
  assert.equal(dateWithWeekday('2026-02-30'),'2026-02-30');
  const result={state:'sent',provider_message_id:'message-1',provider_thread_id:'thread-2',outbox_id:'job',readback_pending:true};
  assert.equal(sentReceipt('case',{...result,state:'unknown'}),null);
  assert.equal(sentReceipt('case',{...result,provider_thread_id:null}),null);
  assert.deepEqual(sentReceipt('case',result),{caseId:'case',messageId:'message-1',threadId:'thread-2',jobId:'job',repairPending:true});
  let attempts=0;
  const wait=async()=>{};
  assert.equal(await readSentHistory(async()=>{if(++attempts<3)throw Error('not_indexed');return 'found';},{current:()=>true,wait}),'found');
  assert.equal(attempts,3);
  attempts=0;
  await assert.rejects(readSentHistory(async()=>{attempts++;throw Error('not_indexed');},{current:()=>true,wait}),/sent_readback_unavailable/);
  assert.equal(attempts,3);
  attempts=0;
  await assert.rejects(readSentHistory(async()=>{attempts++;throw Object.assign(Error('denied'),{status:403});},{current:()=>true,wait}),/denied/);
  assert.equal(attempts,1);
  await assert.rejects(readSentHistory(async()=>{throw Error('unexpected read');},{current:()=>false,wait}),/sent_readback_unavailable/);
  assert.equal(sentNotice('pending'),'送信済み／履歴の更新待ち');
  const msg={inquiry_id:'case',gmail_message_id:'message-1',gmail_thread_id:'thread-2',direction:'outbound',to_addresses:['same@example.test']};
  const timeline=conversationTimeline({id:'case'},[msg,{...msg,job_id:'job'},{...msg,inquiry_id:'other',gmail_message_id:'message-2'}],[]);
  assert.equal(timeline.length,1);
  assert.equal(timeline[0].message.gmail_thread_id,'thread-2');
  console.log('PAUI-186 confirmed delivery, bounded readback, case identity and date/time: PASS');
})().catch(error=>{console.error(error);process.exitCode=1;});
