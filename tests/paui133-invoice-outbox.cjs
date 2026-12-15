'use strict';const assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');const {setup}=require('./validate-pam-025-direct-confirmation.cjs');
async function main(){global.fetch=async()=>{throw Error('LIVE_NETWORK_FORBIDDEN');};const f=await setup();try{
 for(const file of ['20261204040858_paui114_preserve_active_confirmation.sql','20261210191538_paui133_payment_basis.sql','20261210195309_paui133_invoice_mail.sql','20261211090000_paui132_confirmation_attachments.sql','20261211092000_paui132_claim_confirmation.sql'])
  await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',file),'utf8'));
 const invoice=crypto.randomUUID(),doc=crypto.randomUUID(),hash=crypto.createHash('sha256').update(f.quote).digest('hex');
 await f.db.query('select public.paui133_register_invoice($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[f.actor.id,f.inquiryId,0,crypto.randomUUID(),invoice,doc,'請求.pdf',f.quote.toString('base64'),hash,10000,true,false]);
 await f.db.query("update pa_inquiries set status='cancelled' where id=$1",[f.inquiryId]);
 const bytes=Buffer.from('fixture'),item={filename:'資料.txt',mime_type:'text/plain',size:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),data:bytes.toString('base64')};
 const binding={delivery_mode:'new_message',purpose:'invoice',actor_id:f.actor.id,basis_revision:1,invoice_delivery_ids:[],paui132_draft_fingerprint:'a'.repeat(64),paui132_reference_attachments:[{filename:item.filename,mime_type:item.mime_type,size:item.size,sha256:item.sha256}]};
 const sql='select public.paui133_queue_invoice_mail($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb) result',operation=crypto.randomUUID();
 const args=[f.actor.id,f.inquiryId,invoice,1,operation,'changed@example.invalid','請求','本文',JSON.stringify(binding),JSON.stringify([item])];
 const bad=args.slice();bad[9]=JSON.stringify([{...item,data:Buffer.from('wrong').toString('base64')}]);await assert.rejects(f.db.query(sql,bad),/document_identity_mismatch/u);
 assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n,0);
 const queued=(await f.db.query(sql,args)).rows[0].result;assert.equal((await f.db.query(sql,args)).rows[0].result.already_committed,true);
 await assert.rejects(f.service.dispatch({case_id:f.otherId,job_id:queued.outbox_id},f.actor),/outbox_not_found/u);
 assert.equal((await f.db.query('select state from pa_commercial_outbox where id=$1',[queued.outbox_id])).rows[0].state,'queued');
 assert.equal(f.state.sendCount,0);
 const dup=args.slice();dup[4]=crypto.randomUUID();await assert.rejects(f.db.query(sql,dup),/stale_confirmation_preview/u);
 const lease=crypto.randomUUID();await f.db.query('select public.pa_v5_outbox_claim($1,$2,$3)',[f.actor.id,queued.outbox_id,lease]);
 await assert.rejects(f.db.query('select public.paui133_confirm_payment($1,$2,$3,$4,$5,$6,$7)',[f.actor.id,f.inquiryId,1,crypto.randomUUID(),'cash',null,null]),/invoice_delivery_in_progress/u);
 assert.equal((await f.db.query('select revision from paui133_payment_basis where inquiry_id=$1',[f.inquiryId])).rows[0].revision,1);
 await f.db.query("update pa_commercial_outbox set lease_expires_at=lease_expires_at+interval '1 minute' where id=$1",[queued.outbox_id]);
 await assert.rejects(f.db.query('update pa_commercial_outbox set lease_id=$2 where id=$1',[queued.outbox_id,crypto.randomUUID()]),/outbox_unknown_requires_reconciliation/u);
 // A definite failure before the provider unlocks the basis; the stale job
 // must not subsequently be claimed against a different reviewed revision.
 await f.db.query("update pa_commercial_outbox set state='failed',delivery_state='failed_before_provider',provider_request_started=false,provider_response_received=false where id=$1",[queued.outbox_id]);
 await f.db.query('select public.paui133_confirm_payment($1,$2,$3,$4,$5,$6,$7)',[f.actor.id,f.inquiryId,1,crypto.randomUUID(),'cash',null,null]);
 await assert.rejects(f.db.query('select public.pa_v5_outbox_claim($1,$2,$3)',[f.actor.id,queued.outbox_id,crypto.randomUUID()]),/payment_basis_changed/u);
 // A stale preview cannot create another job after a competing send, but a
 // newly reviewed preview may deliberately resend the same invoice.
 await f.db.query("update pa_commercial_outbox set state='sent',delivery_state='sent' where id=$1",[queued.outbox_id]);
 const stale=args.slice();stale[2]=invoice;stale[3]=2;stale[4]=crypto.randomUUID();
 stale[8]=JSON.stringify({...binding,basis_revision:2});
 await assert.rejects(f.db.query(sql,stale),/stale_confirmation_preview/u);
 const reviewed=stale.slice();reviewed[4]=crypto.randomUUID();reviewed[8]=JSON.stringify({...binding,basis_revision:2,invoice_delivery_ids:[queued.outbox_id]});
 const resend=(await f.db.query(sql,reviewed)).rows[0].result;assert.equal(resend.state,'queued');
 assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where inquiry_id=$1 and job_kind='invoice'",[f.inquiryId])).rows[0].n,2);
 assert.equal(f.state.sendCount,0);console.log('PAUI-133 invoice outbox atomicity: PASS');
}finally{await f.db.close();}}main().catch(e=>{console.error(e);process.exitCode=1;});
