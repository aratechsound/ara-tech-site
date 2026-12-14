'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { setup } = require('./validate-pam-025-direct-confirmation.cjs');
const { createService } = require('../api/_pa-commercial.cjs');
const { PDFDocument, PDFArray, decodePDFRawStream } = require('pdf-lib');

async function main() {
  global.fetch = async () => { throw Error('LIVE_NETWORK_FORBIDDEN'); };
  const f = await setup();
  try {
    for (const file of ['20261211090000_paui132_confirmation_attachments.sql','20261211091000_paui132_issue_confirmation.sql','20261211092000_paui132_claim_confirmation.sql'])
      await f.db.exec(fs.readFileSync(path.join(__dirname,'../supabase/migrations',file),'utf8'));
    const rentalPeriod=process.env.PAUI163_ESTIMATE_SCOPE?'12月25日〜12月28日':null;
    if(rentalPeriod){
      const quote=await PDFDocument.create();
      quote.registerFontkit(require('@pdf-lib/fontkit'));
      const font=await quote.embedFont(fs.readFileSync(path.join(__dirname,'../api/contract-fonts/NotoSansJP.ttf')),{subset:true});
      quote.addPage().drawText('レンタル期間：12/25～12/28',{font,x:40,y:790});
      f.quote=Buffer.from(await quote.save());
      await f.db.query('update pa_inquiries set request_summary=$1 where id=$2',['初回問い合わせ：12月27日返却の予定。空き状況を教えてください。',f.inquiryId]);
    }
    await f.createEstimate();
    await f.db.query('delete from pa_gmail_thread_links where inquiry_id=$1',[f.inquiryId]);
    await f.db.query('update pa_inquiries set email=null where id=$1',[f.inquiryId]);
    const fetchImpl = async (url, options = {}) => {
      if (new URL(url).pathname.endsWith('/paui132_confirmation_attachments')) {
        const params = new URL(url).searchParams, job = params.get('outbox_id').slice(3), caseId = params.get('inquiry_id').slice(3);
        const rows = (await f.db.query('select position,filename,mime_type,content,sha256 from paui132_confirmation_attachments where outbox_id=$1 and inquiry_id=$2 order by position',[job,caseId])).rows;
        return new Response(JSON.stringify(rows.map(row => ({...row,content:'\\x'+Buffer.from(row.content).toString('hex')}))),{status:200,headers:{'content-type':'application/json'}});
      }
      if (!new URL(url).pathname.endsWith('/rpc/paui132_issue_confirmation')) return f.fetchImpl(url, options);
      const input = JSON.parse(options.body), keys = Object.keys(input);
      const sql = `select public.paui132_issue_confirmation(${keys.map((key,i) => `${key} => $${i+1}`).join(',')}) result`;
      const values = keys.map(key => typeof input[key] === 'object' ? JSON.stringify(input[key]) : input[key]);
      const result = (await f.db.query(sql,values)).rows[0].result;
      return new Response(JSON.stringify(result),{status:200,headers:{'content-type':'application/json'}});
    };
    let deliveryCount=0,releaseProvider,markProviderStarted;
    const providerStarted=new Promise(resolve=>{markProviderStarted=resolve;});
    const sendTransport=async(job,files,trace)=>{
      deliveryCount++;
      assert.equal(job.recipient,'changed@example.invalid');
      assert.deepEqual(files.map(file=>file.filename),['見積書 2026.10.18 龍姫湖まつり（正式原本）.pdf','資料.txt']);
      assert.deepEqual(Buffer.from(files[1].data,'base64url'),Buffer.from('reference'));
      if(process.env.PAUI132_FORMAL_REVOKE_INFLIGHT){
        markProviderStarted();await new Promise(resolve=>{releaseProvider=resolve;});
        trace.provider_response_received=true;trace.provider_http_status=503;throw Error('synthetic provider outcome unknown');
      }
      return {gmail_message_id:'synthetic_message_1',gmail_thread_id:'synthetic_thread_1'};
    };
    const providerTest=Boolean(process.env.PAUI132_PROVIDER_TEST || process.env.PAUI132_PROVIDER_UNKNOWN);
    const service=createService({fetchImpl,...(providerTest ? {} : {sendTransport})});
    const input={case_id:f.inquiryId,recipient:'changed@example.invalid',subject:'変更件名',body:'自由本文',
      attachments:[{filename:'資料.txt',mime_type:'text/plain',data:Buffer.from('reference').toString('base64url')}]};
    if(process.env.PAUI162_DOCUMENT_PREVIEW){
      const model=await service.confirmationDraftDocument(input);
      const quote=await PDFDocument.load(f.quote);
      const receipt=await service.confirmationDraftReceipt({...input,document_fingerprint:model.fingerprint});
      assert.equal((await PDFDocument.load(receipt.bytes)).getPageCount(),quote.getPageCount()+2);
      assert.deepEqual(model.customer_snapshot.related_documents,[]);
      assert.deepEqual(model.customer_snapshot.customer_acknowledgement.quote_scope,{
        source:'bound_estimate',sha256:model.estimate.sha256,rental_period:rentalPeriod
      });
      assert.equal(model.estimate.sha256,crypto.createHash('sha256').update(f.quote).digest('hex'));
      const again=await service.confirmationDraftDocument(input);
      assert.equal(again.fingerprint,model.fingerprint);
      await assert.rejects(service.confirmationDraftReceipt({...input,document_fingerprint:'0'.repeat(64)}),/stale_confirmation_preview/u);
      if(model.amount_extraction.status==='HIGH_CONFIDENCE')
        assert.equal(model.amount_extraction.amount_minor,model.estimate.amount_minor);
      else await assert.rejects(service.confirmationDraftPreview({...input,document_fingerprint:model.fingerprint}),/estimate_amount_review_required/u);
      input.document_fingerprint=model.fingerprint;
      input.amount_confirmed=true;
    }
    const preview=await service.confirmationDraftPreview(input,f.actor);
    const op=crypto.randomUUID(), issue={...input,preview_fingerprint:preview.fingerprint,operation_id:op};
    for (const change of [{recipient:'other@example.invalid'},{subject:'変更後'},{body:'変更後'}, {attachments:[]},
      {attachments:[{filename:'資料.txt',mime_type:'text/plain',data:Buffer.from('Reference').toString('base64url')}]}])
      await assert.rejects(service.issueDraftConfirmation({...issue,...change},f.actor),/stale_confirmation_preview/u);
    assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers')).rows[0].n,0);
    if(process.env.PAUI132_FORMAL_REVOKE_INFLIGHT){
      const sending=service.issueDraftConfirmationAndSend(issue,f.actor);
      await providerStarted;
      const job=(await f.db.query("select id,aggregate_id,state from pa_commercial_outbox where inquiry_id=$1 and job_kind='confirmation'",[f.inquiryId])).rows[0];
      assert.equal(job.state,'processing');assert.equal(deliveryCount,1);
      await service.revoke({case_id:f.inquiryId,offer_id:job.aggregate_id,operation_id:crypto.randomUUID(),reason:'合成の条件見直し'},f.actor);
      releaseProvider();await assert.rejects(sending,/synthetic provider outcome unknown/u);
      assert.equal((await f.db.query('select state from pa_commercial_outbox where id=$1',[job.id])).rows[0].state,'unknown');
      assert.equal((await f.db.query('select state from pa_contract_tokens where offer_id=$1',[job.aggregate_id])).rows[0].state,'revoked');
      const retry=await service.issueDraftConfirmationAndSend(issue,f.actor);assert.equal(retry.state,'unknown');assert.equal(retry.already_committed,true);
      await assert.rejects(service.confirmationDraftPreview(input,f.actor),/delivery_outcome_unresolved/u);
      assert.equal(deliveryCount,1);assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where inquiry_id=$1 and job_kind='confirmation'",[f.inquiryId])).rows[0].n,1);
      console.log('PAUI-136 revoke during provider UNKNOWN prevents resend: PASS');return;
    }
    if(process.env.PAUI132_CLOSED_PREFLIGHT){
      for(const status of ['closed','cancelled','declined','schedule_unavailable']){
        await f.db.query('update pa_inquiries set status=$2 where id=$1',[f.inquiryId,status]);
        await assert.rejects(service.issueDraftConfirmationAndSend(issue,f.actor),/case_unavailable|stale_confirmation_preview/u);
      }
      assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers')).rows[0].n,0);
      assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n,0);
      assert.equal(deliveryCount,0);assert.equal(f.state.sendCount,0);
      console.log('PAUI-132 terminal case after preview rejects issue and send: PASS');return;
    }
    if(process.env.PAUI132_ADMIN_REVOKE_PREFLIGHT){
      await f.db.query('delete from work_admins where user_id=$1',[f.actor.id]);
      await assert.rejects(service.issueDraftConfirmationAndSend(issue,f.actor),/not_authorized/u);
      assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers')).rows[0].n,0);
      assert.equal((await f.db.query('select count(*)::int n from pa_commercial_outbox')).rows[0].n,0);
      assert.equal(deliveryCount,0);assert.equal(f.state.sendCount,0);
      console.log('PAUI-132 revoked admin after preview rejects issue and send: PASS');return;
    }
    if(process.env.PAUI132_COMPETING_FORMAL_PREVIEW){
      const competing={...issue,operation_id:crypto.randomUUID()};
      if(process.env.PAUI132_FORMAL_PARALLEL){
        const results=await Promise.allSettled([service.issueDraftConfirmationAndSend(issue,f.actor),service.issueDraftConfirmationAndSend(competing,f.actor)]);
        assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
        assert.equal(results.filter(result=>result.status==='rejected').length,1);
        assert.match(String(results.find(result=>result.status==='rejected').reason),/confirmation_already_active|stale_confirmation_preview|commercial_state_changed/u);
        assert.equal(deliveryCount,1);
        assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers where inquiry_id=$1',[f.inquiryId])).rows[0].n,1);
        assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where inquiry_id=$1 and job_kind='confirmation'",[f.inquiryId])).rows[0].n,1);
        console.log('PAUI-132 parallel formal previews create one delivery: PASS');return;
      }
      const sent=await service.issueDraftConfirmationAndSend(issue,f.actor);assert.equal(sent.state,'sent');
      const originalOffer=(await f.db.query('select * from pa_contract_offers where id=$1',[sent.id])).rows[0];
      if(process.env.PAUI132_FORMAL_REVOKED_STALE)
        await service.revoke({case_id:f.inquiryId,offer_id:sent.id,operation_id:crypto.randomUUID(),reason:'合成の条件見直し'},f.actor);
      await assert.rejects(service.issueDraftConfirmationAndSend(competing,f.actor),/confirmation_already_active|stale_confirmation_preview/u);
      assert.equal(deliveryCount,1);
      assert.equal((await f.db.query('select count(*)::int n from pa_contract_offers where inquiry_id=$1',[f.inquiryId])).rows[0].n,1);
      assert.equal((await f.db.query("select count(*)::int n from pa_commercial_outbox where inquiry_id=$1 and job_kind='confirmation'",[f.inquiryId])).rows[0].n,1);
      if(process.env.PAUI132_FORMAL_REVOKED_STALE){
        const fresh=await service.confirmationDraftPreview(input,f.actor);
        const reissued=await service.issueDraftConfirmationAndSend({...input,preview_fingerprint:fresh.fingerprint,operation_id:crypto.randomUUID()},f.actor);
        assert.equal(reissued.state,'sent');assert.notEqual(reissued.id,sent.id);assert.equal(deliveryCount,2);
        assert.deepEqual((await f.db.query('select * from pa_contract_offers where id=$1',[sent.id])).rows[0],originalOffer);
        assert.equal((await f.db.query('select state from pa_contract_tokens where offer_id=$1',[sent.id])).rows[0].state,'revoked');
      }
      console.log('PAUI-132 competing formal preview creates no duplicate: PASS');return;
    }
    if (process.env.PAUI132_SINGLE_CONFIRM) {
      const sent=await service.issueDraftConfirmationAndSend(issue,f.actor);
      assert.equal(sent.state,'sent');
      assert.equal(deliveryCount,1);
      const repeated=await service.issueDraftConfirmationAndSend(issue,f.actor);
      assert.equal(repeated.already_committed,true);assert.equal(repeated.readback_pending,true);
      assert.equal(deliveryCount,1);
      console.log('PAUI-132 single-confirm issue/send: PASS');
      return;
    }
    const issued=await service.issueDraftConfirmation(issue,f.actor);
    if(process.env.PAUI132_EXPIRY_TEST){
      const expiredId=crypto.randomUUID(),token='e'.repeat(64);
      await service.revoke({case_id:f.inquiryId,offer_id:issued.id,operation_id:crypto.randomUUID(),reason:'隔離期限試験の準備'},f.actor);
      await f.db.query("insert into pa_contract_offers select $1,inquiry_id,99,now()-interval '8 days',now()-interval '1 second',issued_by,snapshot,snapshot_sha256,quote_pdf,quote_sha256 from pa_contract_offers where id=$2",[expiredId,issued.id]);
      await f.db.query('insert into pa_contract_tokens(offer_id,token_hash) values($1,$2)',[expiredId,crypto.createHash('sha256').update(token).digest('hex')]);
      const digest=(await f.db.query('select snapshot_sha256 from pa_contract_offers where id=$1',[expiredId])).rows[0].snapshot_sha256;
      await assert.rejects(f.contract.view(token),/expired_link/i);
      await assert.rejects(f.contract.accept({token,offer_id:expiredId,snapshot_sha256:digest,confirmer_name:'合成確認者',agree:true}),/expired_link/i);
      assert.equal((await f.db.query('select count(*)::int n from pa_contracts where id=$1',[expiredId])).rows[0].n,0);
      assert.equal(f.state.sendCount,0);console.log('PAUI-132 expired confirmation cannot be accepted: PASS');return;
    }
    if(process.env.PAUI132_REVOKE_TEST || process.env.PAUI132_REISSUE_TEST){
      const token=issued.secret_url_returned_once.split('#')[1];
      const digest=(await f.db.query('select snapshot_sha256 from pa_contract_offers where id=$1',[issued.id])).rows[0].snapshot_sha256;
      await service.revoke({case_id:f.inquiryId,offer_id:issued.id,operation_id:crypto.randomUUID(),reason:'隔離試験の条件変更'},f.actor);
      await assert.rejects(service.dispatch({case_id:f.inquiryId,offer_id:issued.id,job_id:issued.outbox_id},f.actor),/invalid_contract/u);
      assert.equal(deliveryCount,0);
      await assert.rejects(f.contract.view(token),/invalid_link|revoked/i);
      await assert.rejects(f.contract.accept({token,offer_id:issued.id,snapshot_sha256:digest,confirmer_name:'合成確認者',agree:true}),/invalid_link|revoked/i);
      assert.equal((await f.db.query('select count(*)::int n from pa_contracts where id=$1',[issued.id])).rows[0].n,0);
      if(process.env.PAUI132_REISSUE_TEST){
        const oldOffer=(await f.db.query('select snapshot,quote_pdf from pa_contract_offers where id=$1',[issued.id])).rows[0];
        const commercial=(await f.db.query('select revision,current_estimate_revision_id from pa_case_commercial_state where inquiry_id=$1',[f.inquiryId])).rows[0];
        const revised=Buffer.concat([f.quote,Buffer.from('\n% revised synthetic original\n')]);
        await service.issueEstimate({case_id:f.inquiryId,expected_revision:commercial.revision,expected_current:commercial.current_estimate_revision_id,
          operation_id:crypto.randomUUID(),document_id:crypto.randomUUID(),filename:'改訂見積.pdf',content_base64:revised.toString('base64'),
          sha256:crypto.createHash('sha256').update(revised).digest('hex'),amount_minor:120000,currency:'JPY',tax_basis:'tax_included',
          conditions:{source:'synthetic revision'},source_kind:'managed_send',source_sent_at:null,body:'改訂原本の登録',cc_addresses:[],confirmation_mode:'DIRECT_CONFIRM_WITH_ESTIMATE'},f.actor);
        const freshPreview=await service.confirmationDraftPreview(input,f.actor);
        const replacement=await service.issueDraftConfirmation({...input,preview_fingerprint:freshPreview.fingerprint,operation_id:crypto.randomUUID()},f.actor);
        assert.notEqual(replacement.id,issued.id);
        const replacementOffer=(await f.db.query('select snapshot,quote_pdf from pa_contract_offers where id=$1',[replacement.id])).rows[0];
        assert.deepEqual(Buffer.from(oldOffer.quote_pdf),f.quote);
        assert.deepEqual(Buffer.from(replacementOffer.quote_pdf),revised);
        assert.equal(Number(replacementOffer.snapshot.estimate.amount_minor),120000);
        assert.deepEqual((await f.db.query('select snapshot,quote_pdf from pa_contract_offers where id=$1',[issued.id])).rows[0],oldOffer);
        const replacementToken=replacement.secret_url_returned_once.split('#')[1];
        const replacementDigest=(await f.db.query('select snapshot_sha256 from pa_contract_offers where id=$1',[replacement.id])).rows[0].snapshot_sha256;
        await assert.rejects(f.contract.accept({token,offer_id:issued.id,snapshot_sha256:digest,confirmer_name:'合成確認者',agree:true}),/invalid_link|revoked/i);
        const accepted=await f.contract.accept({token:replacementToken,offer_id:replacement.id,snapshot_sha256:replacementDigest,confirmer_name:'合成確認者',agree:true});
        assert.equal(accepted.state,'accepted');
        assert.equal((await f.db.query('select count(*)::int n from pa_contracts where id=$1',[issued.id])).rows[0].n,0);
        assert.equal((await f.db.query('select count(*)::int n from pa_contracts where id=$1',[replacement.id])).rows[0].n,1);
        const receiptJob=(await f.db.query("select recipient from pa_commercial_outbox where aggregate_id=$1 and job_kind='accept_receipt'",[replacement.id])).rows[0];
        assert.equal(receiptJob.recipient,input.recipient);
        const receipt=await f.contract.ensureReceipt(f.inquiryId,replacement.id);
        const receiptPdf=await PDFDocument.load(receipt.bytes), revisedPdf=await PDFDocument.load(revised);
        assert.equal(receiptPdf.getPageCount(),2+revisedPdf.getPageCount());
        const pageContents=(doc,page)=>{const content=page.node.Contents(), refs=content instanceof PDFArray?content.asArray():[content];
          return refs.map(ref=>Buffer.from(decodePDFRawStream(doc.context.lookup(ref)).decode()).toString('hex'));};
        for(let i=0;i<revisedPdf.getPageCount();i++)
          assert.deepEqual(pageContents(receiptPdf,receiptPdf.getPage(i+2)),pageContents(revisedPdf,revisedPdf.getPage(i)));
        console.log('PAUI-132 revoked confirmation and revised-quote replacement acceptance: PASS');return;
      }
      assert.equal(f.state.sendCount,0);console.log('PAUI-132 revoked new confirmation cannot be accepted: PASS');return;
    }
    const row=(await f.db.query('select x.recipient,x.subject,x.body_text,o.snapshot,i.email from pa_commercial_outbox x join pa_contract_offers o on o.id=x.aggregate_id join pa_inquiries i on i.id=x.inquiry_id where x.id=$1',[issued.outbox_id])).rows[0];
    assert.equal(row.recipient,input.recipient); assert.equal(row.snapshot.recipient,input.recipient);
    assert.equal(row.email,null); assert.equal(row.subject,input.subject);
    assert.match(row.body_text,/\{\{CONFIRMATION_URL\}\}/u);
    assert.equal((await f.db.query('select count(*)::int n from paui132_confirmation_attachments where outbox_id=$1',[issued.outbox_id])).rows[0].n,1);
    assert.equal((await service.issueDraftConfirmation(issue,f.actor)).already_committed,true);
    await assert.rejects(service.issueDraftConfirmation({...issue,body:'変えた本文'},f.actor),/idempotency_payload_mismatch/u);
    const sendPreview=await service.confirmationSendPreview({case_id:f.inquiryId,offer_id:issued.id},f.actor);
    assert.equal(sendPreview.recipient.to,input.recipient);
    assert.deepEqual(sendPreview.attachments.map(file=>file.filename),[row.snapshot.estimate.original_filename,'資料.txt']);
    assert.match(sendPreview.email.body,/自由本文/u);
    await assert.rejects(f.db.query('select public.pa_v5_outbox_claim($1,$2,$3)',[f.actor.id,issued.outbox_id,crypto.randomUUID()]),/confirmation_send_owner_approval_required/u);
    const dispatch={case_id:f.inquiryId,offer_id:issued.id,job_id:issued.outbox_id,preview_fingerprint:sendPreview.fingerprint};
    await assert.rejects(service.dispatch({...dispatch,preview_fingerprint:'0'.repeat(64)},f.actor),/stale_confirmation_preview/u);
    if (process.env.PAUI132_PROVIDER_UNKNOWN) {
      f.state.transport='uncertain';
      await assert.rejects(service.dispatch(dispatch,f.actor));
      assert.equal((await f.db.query('select state from pa_commercial_outbox where id=$1',[issued.outbox_id])).rows[0].state,'unknown');
      await assert.rejects(service.dispatch(dispatch,f.actor));
      assert.equal(f.state.sendCount,1);
      console.log('PAUI-132 unknown delivery: PASS');
      return;
    }
    const delivered=await service.dispatch(dispatch,f.actor);
    assert.equal(delivered.state,'sent');
    assert.equal(delivered.readback_pending,true,'provider receipt persists even when history cannot be verified');
    const repeated=await service.dispatch(dispatch,f.actor);
    assert.equal(repeated.already_committed,true);
    assert.equal(repeated.readback_pending,true);
    if (process.env.PAUI132_PROVIDER_TEST) {
      assert.equal(f.state.sendCount,1);
      assert.equal(f.state.lastRaw.threadId,undefined);
      const raw=Buffer.from(f.state.lastRaw.raw,'base64url').toString('utf8');
      assert.match(raw,/To: changed@example\.invalid/u);
      assert.match(raw,/Message-ID: <pa-once-[a-f0-9]{64}@ara-tech\.cc>/u);
      assert.match(raw,/https:\/\/example\.invalid\/pa-contract\.html#/u);
      assert.match(raw,/cmVmZXJlbmNl/u);
      const token=issued.secret_url_returned_once.split('#')[1];
      const offer=(await f.db.query('select snapshot,snapshot_sha256 from pa_contract_offers where id=$1',[issued.id])).rows[0];
      const issuedView=await f.contract.view(token);
      assert.deepEqual(issuedView.snapshot.customer_acknowledgement.quote_scope,offer.snapshot.customer_acknowledgement.quote_scope);
      assert.equal(issuedView.snapshot.customer_acknowledgement.quote_scope.sha256,issuedView.snapshot.estimate.sha256);
      assert.equal(issuedView.snapshot.customer_acknowledgement.quote_scope.rental_period,rentalPeriod);
      assert.equal(issuedView.snapshot.case.service_scope,'対象見積書記載の業務');
      if(rentalPeriod){
        assert.match(offer.snapshot.case.service_scope,/12月27日返却/u);
        assert(!JSON.stringify(issuedView.snapshot).includes('12月27日返却'));
      }
      await assert.rejects(f.contract.accept({token,offer_id:issued.id,snapshot_sha256:offer.snapshot_sha256,confirmer_name:'',agree:true}));
      await assert.rejects(f.contract.accept({token,offer_id:issued.id,snapshot_sha256:offer.snapshot_sha256,confirmer_name:'テスト担当',agree:false}));
      assert.equal((await f.db.query('select count(*)::int n from pa_contracts where id=$1',[issued.id])).rows[0].n,0);
      if (process.env.PAUI132_RECEIPT_UNKNOWN) f.state.transport='uncertain';
      if (process.env.PAUI132_RECEIPT_FAILURE) f.state.transport='fail';
      const accepted=await f.contract.accept({token,offer_id:issued.id,snapshot_sha256:offer.snapshot_sha256,confirmer_name:'テスト担当',agree:true});
      assert.equal(accepted.state,'accepted');
      const receiptJob=(await f.db.query("select recipient,state from pa_commercial_outbox where aggregate_id=$1 and job_kind='accept_receipt'",[issued.id])).rows[0];
      assert.equal(receiptJob.recipient,input.recipient);
      assert.equal((await f.db.query('select count(*)::int n from pa_contracts where id=$1',[issued.id])).rows[0].n,1);
      assert.equal(accepted.email_status,receiptJob.state);
      assert.equal(accepted.receipt_status,'ready');
      const receipt=await f.contract.ensureReceipt(f.inquiryId,issued.id);
      const receiptPdf=await PDFDocument.load(receipt.bytes), quotePdf=await PDFDocument.load(f.quote);
      const receiptRecord=(await f.db.query('select cover_pages,quote_pages from pa_contract_receipts where contract_id=$1',[issued.id])).rows[0];
      assert.equal(receiptRecord.cover_pages,2);
      assert.equal(receiptRecord.quote_pages,quotePdf.getPageCount());
      assert.equal(receiptPdf.getPageCount(),2+quotePdf.getPageCount());
      const contents=(doc,page)=>{const raw=page.node.Contents(), refs=raw instanceof PDFArray?raw.asArray():[raw];
        return refs.map(ref=>Buffer.from(decodePDFRawStream(doc.context.lookup(ref)).decode()).toString('hex'));};
      for(let i=0;i<quotePdf.getPageCount();i++)
        assert.deepEqual(contents(receiptPdf,receiptPdf.getPage(i+2)),contents(quotePdf,quotePdf.getPage(i)),'receipt retains quote page content');
      assert.equal(accepted.email_status,process.env.PAUI132_RECEIPT_UNKNOWN?'unknown':process.env.PAUI132_RECEIPT_FAILURE?'failed':'sent');
      assert.equal(f.state.sendCount,2);
      const repeatedAcceptance=await f.contract.accept({token,offer_id:issued.id,snapshot_sha256:offer.snapshot_sha256,confirmer_name:'テスト担当',agree:true});
      assert.equal(repeatedAcceptance.already_received,true);
      assert.equal(f.state.sendCount,2);
      if (process.env.PAUI132_RECEIPT_FAILURE) {
        assert.equal((await f.db.query('select count(*)::int n from pa_contracts where id=$1',[issued.id])).rows[0].n,1);
        const jobs=(await f.db.query("select state from pa_commercial_outbox where aggregate_id=$1 and job_kind='accept_receipt'",[issued.id])).rows;
        assert.equal(jobs.length,1);
        assert.equal(jobs[0].state,'failed');
        console.log('PAUI-132 receipt provider failure preserves accepted contract without automatic resend: PASS');
      }
    } else {
      assert.equal(deliveryCount,1);
      assert.equal(f.state.sendCount,0);
    }
    console.log('PAUI-132 draft issue: PASS');
  } finally { await f.db.close(); }
}
main().catch(error => {console.error(error);process.exitCode=1;});
