-- Generated from PAM-025; see tests/helpers/generate-paui132-issue-migration.py. Candidate only.
begin;
create or replace function public.pa_v5_outbox_claim(p_actor uuid,p_job uuid,p_lease uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_job public.pa_commercial_outbox%rowtype; v_job_case uuid; v_current uuid; v_token text; v_expiry timestamptz;
begin
 perform public.pa_v5_assert_admin(p_actor);
 select inquiry_id into v_job_case from public.pa_commercial_outbox where id=p_job;
 if not found then raise exception 'outbox_not_found'; end if;
 perform 1 from public.pa_inquiries where id=v_job_case for update;
 select * into v_job from public.pa_commercial_outbox where id=p_job for update;
 if not found or v_job.inquiry_id<>v_job_case then raise exception 'outbox_not_found'; end if;
 if v_job.state='sent' then return jsonb_build_object('id',v_job.id,'state','sent','already_committed',true); end if;
 if v_job.state='cancelled' then return jsonb_build_object('id',v_job.id,'state','cancelled','already_committed',true); end if;
 if v_job.state='unknown' or v_job.delivery_state='unknown_after_provider_start' then raise exception 'outbox_unknown_requires_reconciliation'; end if;
 if v_job.state='processing' and v_job.lease_expires_at>now() then raise exception 'outbox_busy'; end if;
 if v_job.job_kind='accept_receipt' and (v_job.state='processing' or (v_job.state='failed' and (
   v_job.provider_message_id is null and (
     (v_job.delivery_state='failed_before_provider' and v_job.provider_request_started is false) or
     (v_job.delivery_state='failed_after_provider_response' and v_job.provider_request_started is true
       and v_job.provider_response_received is true and coalesce(v_job.provider_http_status in (400,401,403,404,413,429),false))
   )
 ) is not true)) then raise exception 'outbox_unknown_requires_reconciliation'; end if;
 if v_job.state='processing' and v_job.reply_binding->>'confirmation_mode'='DIRECT_CONFIRM_WITH_ESTIMATE'
 then raise exception 'outbox_unknown_requires_reconciliation'; end if;
 select current_estimate_revision_id into v_current from public.pa_case_commercial_state where inquiry_id=v_job.inquiry_id for update;
 if v_job.job_kind='estimate' and v_job.aggregate_id is distinct from v_current then
   update public.pa_commercial_outbox set state='cancelled',delivery_state='cancelled',finished_at=now(),last_error_code='estimate_superseded' where id=p_job;
   return jsonb_build_object('id',p_job,'state','cancelled','reason','estimate_superseded');
 end if;
 if v_job.job_kind in ('confirmation','confirmation_reminder') then
   select t.state,o.expires_at into v_token,v_expiry from public.pa_contract_tokens t join public.pa_contract_offers o on o.id=t.offer_id where o.id=v_job.aggregate_id and o.inquiry_id=v_job.inquiry_id for update of t;
   if v_token is distinct from 'active' or v_expiry<=now() or not exists(select 1 from public.pa_contract_offers o where o.id=v_job.aggregate_id and o.estimate_revision_id=v_current) then
     update public.pa_commercial_outbox set state='cancelled',delivery_state='cancelled',finished_at=now(),last_error_code='confirmation_unavailable' where id=p_job;
     return jsonb_build_object('id',p_job,'state','cancelled','reason','confirmation_unavailable');
   end if;
 end if;
 if v_job.reply_binding->>'confirmation_mode'='DIRECT_CONFIRM_WITH_ESTIMATE' and v_job.job_kind='confirmation' then
   if exists(select 1 from public.pa_case_commercial_state where inquiry_id=v_job.inquiry_id and estimate_change_state<>'ready')
     or not exists(select 1 from public.pa_contract_offers o
       join public.pa_estimate_revisions e on e.id=o.estimate_revision_id and e.inquiry_id=o.inquiry_id
       join public.pa_commercial_documents d on d.id=e.document_id and d.inquiry_id=o.inquiry_id
       join public.pa_inquiries i on i.id=o.inquiry_id
       left join public.pa_gmail_thread_links l on l.inquiry_id=o.inquiry_id and l.conversation_role='primary_conversation'
       where o.id=v_job.aggregate_id and o.inquiry_id=v_job.inquiry_id and o.estimate_revision_id=v_current
         and ((v_job.reply_binding->>'delivery_mode'='new_message'
             and v_job.reply_binding->>'thread_id' is null
             and v_job.recipient=o.snapshot->>'recipient'
             and jsonb_typeof(v_job.reply_binding->'paui132_reference_attachments')='array')
           or (coalesce(v_job.reply_binding->>'delivery_mode','reply')<>'new_message'
             and v_job.recipient=i.email and l.gmail_thread_id=v_job.reply_binding->>'thread_id'))
         and o.quote_pdf=d.content and o.quote_sha256=d.sha256 and d.sha256=encode(sha256(d.content),'hex')
         and (o.snapshot->'estimate'->>'amount_minor')::bigint=e.amount_minor
         and (o.snapshot->'estimate'->>'revision_number')::integer=e.revision_number
         and o.snapshot->'estimate'->>'original_filename'=d.original_filename
         and v_job.attachment_ids=array[d.id])
   then raise exception 'confirmation_send_authority_changed'; end if;
 end if;
 if v_job.job_kind='confirmation' and (
   v_job.confirmation_send_authorized_at is null or v_job.confirmation_send_authorized_by is distinct from p_actor
   or v_job.confirmation_send_authority_sha256 is null
   or v_job.confirmation_send_authorized_at<clock_timestamp()-interval '10 minutes'
 ) then raise exception 'confirmation_send_owner_approval_required'; end if;
 if v_job.job_kind='accept_receipt' and not exists(
   select 1 from public.pa_contracts c join public.pa_contract_tokens t on t.offer_id=c.id
    where c.id=v_job.aggregate_id and c.inquiry_id=v_job.inquiry_id and t.state='accepted')
 then
   update public.pa_commercial_outbox set state='cancelled',delivery_state='cancelled',finished_at=now(),last_error_code='accepted_contract_unavailable' where id=p_job;
   return jsonb_build_object('id',p_job,'state','cancelled','reason','accepted_contract_unavailable');
 end if;
 if v_job.job_kind='change_proposal' and not exists(select 1 from public.pa_change_orders where id=v_job.aggregate_id and inquiry_id=v_job.inquiry_id and state in ('proposal','customer_acknowledged')) then
   update public.pa_commercial_outbox set state='cancelled',delivery_state='cancelled',finished_at=now(),last_error_code='change_proposal_unavailable' where id=p_job;
   return jsonb_build_object('id',p_job,'state','cancelled','reason','change_proposal_unavailable');
 end if;
 if v_job.job_kind='confirmation' then perform set_config('ara_tech.pa_confirmation_claim_job',p_job::text,true); end if;
 update public.pa_commercial_outbox set
   state='processing',delivery_state='processing',lease_id=p_lease,lease_expires_at=now()+interval '10 minutes',
   attempt_count=attempt_count+1,last_error_code=null,failure_phase=null,failure_code=null,safe_error_message=null,
   provider_message_id=null,provider_thread_id=null,provider_request_started=false,provider_response_received=false,
   provider_http_status=null,finished_at=null,
   confirmation_send_authorized_at=case when job_kind='confirmation' then null else confirmation_send_authorized_at end,
   confirmation_send_authorized_by=case when job_kind='confirmation' then null else confirmation_send_authorized_by end,
   confirmation_send_authority_sha256=case when job_kind='confirmation' then null else confirmation_send_authority_sha256 end
 where id=p_job returning * into v_job;
 return to_jsonb(v_job)-'secret_envelope'-'body_text';
end $$;
commit;
