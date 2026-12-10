'use strict';const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');const {setup}=require('./validate-pam-025-direct-confirmation.cjs');
async function main(){global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};const f=await setup();try{
 await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261210191538_paui133_payment_basis.sql'),'utf8'));
 await f.db.query("insert into pa_case_mail_attention(inquiry_id,attention_state) values($1,'handled')",[f.inquiryId]);
 const sql='select public.paui133_close_business_case($1,$2,$3,$4,$5,$6) result';
 await assert.rejects(f.db.query(sql,[f.actor.id,f.inquiryId,0,crypto.randomUUID(),'completed',null]),/payment_confirmation_review_required/u);
 const result=(await f.db.query(sql,[f.actor.id,f.inquiryId,0,crypto.randomUUID(),'completed','合成の支払い不要根拠'])).rows[0].result;
 assert.equal(result.state,'closed');assert.equal((await f.db.query('select count(*)::int n from pa_payment_records')).rows[0].n,0);
 assert.equal((await f.db.query('select count(*)::int n from paui133_payment_basis')).rows[0].n,0);
 console.log('PAUI-133 no-payment completion: PASS');
}finally{await f.db.close();}}main().catch(e=>{console.error(e);process.exitCode=1;});
