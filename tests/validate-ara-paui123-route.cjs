'use strict';
const assert=require('node:assert/strict');
const mail=require('../api/_pa-mail.cjs');
const gmail=require('../api/_pa-gmail.cjs');
const security=require('../api/_request-security.cjs');
const id='11111111-1111-4111-8111-111111111111';
let writes=0,rate=0;
mail.verifyAdmin=async token=>{if(token!=='fixture-admin')throw Error('not_authorized');return {id};};
security.checkRateLimit=async args=>{assert.equal(args.policyName,'PA_GMAIL_SYNC');rate++;return {allowed:true};};
gmail.markMailHandled=async input=>{writes++;assert.equal(input.actorId,id);assert.deepEqual(input.visibleInboundIds,['fake_message']);return {inquiry_id:id,attention_state:'handled'};};
const handler=require('../api/pa-gmail.js');
const request=async (token,origin)=>handler({method:'POST',headers:{host:'ara-tech.cc',origin,authorization:'Bearer '+token},body:{action:'mark_handled',inquiry_id:id,last_seen_inbound_at:'2026-12-01T00:00:00Z',visible_inbound_ids:['fake_message']}},{setHeader(){},status(code){this.code=code;return this;},json(data){return {code:this.code,data};}});
(async()=>{
 const good=await request('fixture-admin','https://ara-tech.cc');assert.equal(good.code,200);assert.equal(good.data.result.attention_state,'handled');
 assert.equal((await request('not-admin','https://ara-tech.cc')).code,401);
 assert.equal((await request('fixture-admin','https://attacker.invalid')).code,403);
 assert.equal(writes,1);assert.equal(rate,1);
 console.log('PAUI123_ROUTE_PASS: authenticated admin, origin and rate checks precede write');
})().catch(error=>{console.error(error);process.exitCode=1;});
