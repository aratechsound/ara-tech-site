-- PAUI-164. Retain the PAUI-132 issuance transaction and add a separate profiled entry point.
begin;
create function public.paui164_issue_confirmation(
 p_actor uuid,p_case uuid,p_expected_revision bigint,p_estimate uuid,p_offer uuid,p_operation uuid,
 p_token_hash text,p_secret_envelope text,p_snapshot jsonb,p_recipient text,p_subject text,p_body text,p_reply_binding jsonb,p_files jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 v_case public.pa_inquiries%rowtype;
 v_state public.pa_case_commercial_state%rowtype;
 v_est public.pa_estimate_revisions%rowtype;
 v_doc public.pa_commercial_documents%rowtype;
 v_version integer;
 v_now timestamptz:=clock_timestamp();
 v_expires timestamptz;
 v_snapshot jsonb;
 v_outbox uuid:=gen_random_uuid();
 v_existing public.pa_contract_offers%rowtype;
 v_contact text;
 v_display text;
 v_event_time text;
 v_estimate_sent_at timestamptz;
 v_mode text:=coalesce(p_snapshot->>'confirmation_mode','LEGACY');
 v_contract_type text:=p_snapshot->>'contract_type';
 v_rental_dates jsonb:=p_snapshot->'rental_dates';
 v_start_month integer;
 v_start_day integer;
 v_end_month integer;
 v_end_day integer;
 v_event_year integer;
 v_year_offset integer;
 v_matching_periods integer;
 v_matching_start date;
 v_matching_end date;
 v_prior_job public.pa_commercial_outbox%rowtype;
begin
 perform public.pa_v5_assert_admin(p_actor);
 perform 1 from public.pa_inquiries where id=p_case for update;
 select o.* into v_existing
   from public.pa_contract_offers o
   join public.pa_commercial_outbox x on x.aggregate_id=o.id
  where x.operation_id=p_operation;
 if found then
   select * into v_prior_job from public.pa_commercial_outbox where operation_id=p_operation;
   if v_existing.inquiry_id is distinct from p_case
     or coalesce(v_existing.snapshot->>'confirmation_mode','LEGACY') is distinct from v_mode
     or v_existing.snapshot->'customer_acknowledgement'->>'preview_fingerprint' is distinct from p_snapshot->'customer_acknowledgement'->>'preview_fingerprint'
     or v_prior_job.recipient is distinct from btrim(p_recipient)
     or v_prior_job.subject is distinct from p_subject or v_prior_job.body_text is distinct from p_body
     or v_prior_job.reply_binding is distinct from p_reply_binding
     or jsonb_typeof(p_files) is distinct from 'array'
     or jsonb_array_length(p_files)<>(select count(*) from public.paui132_confirmation_attachments where outbox_id=v_prior_job.id)
     or exists(select 1 from public.paui132_confirmation_attachments a where a.outbox_id=v_prior_job.id and (
       a.filename is distinct from p_files->a.position->>'filename'
       or a.mime_type is distinct from p_files->a.position->>'mime_type'
       or a.sha256 is distinct from p_files->a.position->>'sha256'
       or replace(encode(a.content,'base64'),chr(10),'') is distinct from p_files->a.position->>'data'))
   then raise exception 'idempotency_payload_mismatch'; end if;
   return jsonb_build_object('id',v_existing.id,'version',v_existing.version,'outbox_id',v_prior_job.id,'already_committed',true);
 end if;
 if v_mode <> 'DIRECT_CONFIRM_WITH_ESTIMATE' then raise exception 'invalid_contract'; end if;

 if p_token_hash!~'^[a-f0-9]{64}$'
   or char_length(coalesce(p_secret_envelope,''))<40
   or jsonb_typeof(p_snapshot)<>'object'
   or jsonb_typeof(p_reply_binding)<>'object'
   or p_snapshot->>'snapshot_schema_version'<>'PA-FORMAL-V5-20260914-1'
   or jsonb_typeof(p_snapshot->'customer_acknowledgement')<>'object'
   or jsonb_typeof(p_snapshot->'conditions')<>'object'
   or jsonb_typeof(p_snapshot->'cancellation_bands')<>'array'
   or jsonb_typeof(p_snapshot->'other_terms_sections')<>'array'
   or coalesce(char_length(p_snapshot->>'payment_terms'),0) not between 1 and 10000
   or coalesce(char_length(p_snapshot->>'cancellation_terms'),0) not between 1 and 10000
   or coalesce(char_length(p_snapshot->>'business_terms'),0) not between 1 and 20000
   or coalesce(char_length(p_snapshot->>'terms_text'),0) not between 1 and 30000
 then raise exception 'invalid_contract'; end if;

 select * into v_case from public.pa_inquiries where id=p_case and deleted_at is null for update;
 if not found or v_case.status in ('closed','cancelled','declined','schedule_unavailable') then raise exception 'case_unavailable'; end if;
 if v_case.case_type is null or v_case.case_type not in ('PA_EVENT','EQUIPMENT_RENTAL')
   or v_contract_type is null or v_contract_type not in ('PA_EVENT','EQUIPMENT_RENTAL')
   or p_snapshot->'preview_binding'->>'case_type' is distinct from v_case.case_type
   or not coalesce((v_contract_type='PA_EVENT' and p_snapshot->>'terms_version'='PA-20261215-v1'
                    and p_snapshot->>'terms_sha256'='793964139cde0aa6bf166cacb7fd3f12b7877585abf4f639832ec6f9cc631961') or
                   (v_contract_type='EQUIPMENT_RENTAL' and p_snapshot->>'terms_version'='RENTAL-20261215-v1'
                    and p_snapshot->>'terms_sha256'='2d0985501ceabe86cdf9f2d49a479ae6c928fad180e75dca422e567c0ea7b3ee'),false)
   or p_snapshot->>'terms_sha256' is distinct from encode(sha256(convert_to(p_snapshot->>'terms_text','UTF8')),'hex')
   or p_snapshot->>'cancellation_basis_date' is null or p_snapshot->>'payment_basis_date' is null
   or (p_snapshot->>'cancellation_basis_date')::date>(p_snapshot->>'payment_basis_date')::date
   or (v_contract_type='PA_EVENT' and (p_snapshot->>'cancellation_basis_date')::date is distinct from v_case.event_date)
   or (v_contract_type='EQUIPMENT_RENTAL' and (coalesce(jsonb_typeof(v_rental_dates),'null')<>'object'
       or v_rental_dates->>'case_id' is distinct from p_case::text
       or v_rental_dates->>'estimate_id' is distinct from p_estimate::text
       or v_rental_dates->>'sha256' is distinct from p_snapshot->'preview_binding'->>'sha256'
       or coalesce(v_rental_dates->>'source','') not in ('quote','operator_confirmed','confirmed_estimate','event_date_derived')
       or (v_rental_dates->>'source'='operator_confirmed' and (v_rental_dates->>'confirmed_by' is distinct from p_actor::text or v_rental_dates->>'confirmed_at' is null))
       or v_rental_dates->>'start' is distinct from p_snapshot->>'cancellation_basis_date'
       or v_rental_dates->>'end' is distinct from p_snapshot->>'payment_basis_date'))
   or coalesce(btrim(p_recipient),'') !~ '^[^[:space:]@<>(),;:]+@[^[:space:]@<>(),;:]+[.][^[:space:]@<>(),;:]+$'
   or coalesce(p_subject,'')='' or p_subject ~ E'[\r\n]'
   or p_reply_binding->>'delivery_mode' is distinct from 'new_message'
   or jsonb_typeof(p_reply_binding->'formal_offer_ids') is distinct from 'array'
   or jsonb_typeof(p_reply_binding->'paui132_reference_attachments') is distinct from 'array'
   or (length(p_body)-length(replace(p_body,'{{CONFIRMATION_URL}}',''))) <> length('{{CONFIRMATION_URL}}')
 then raise exception 'invalid_contract'; end if;

 if v_contract_type='EQUIPMENT_RENTAL' and v_rental_dates->>'source'='event_date_derived' then
   if v_rental_dates->>'event_date' is distinct from v_case.event_date::text
      or v_case.event_date is null
      or v_rental_dates->'method_version' is distinct from '1'::jsonb
      or v_rental_dates ?| array['confirmed_by','confirmed_at']
      or not coalesce((v_rental_dates->'quote_start'->>'month') ~ '^(0?[1-9]|1[0-2])$'
        and (v_rental_dates->'quote_end'->>'month') ~ '^(0?[1-9]|1[0-2])$'
        and (v_rental_dates->'quote_start'->>'day') ~ '^(0?[1-9]|[12][0-9]|3[01])$'
        and (v_rental_dates->'quote_end'->>'day') ~ '^(0?[1-9]|[12][0-9]|3[01])$',false)
   then raise exception 'invalid_contract'; end if;

   v_start_month:=(v_rental_dates->'quote_start'->>'month')::integer;
   v_start_day:=(v_rental_dates->'quote_start'->>'day')::integer;
   v_end_month:=(v_rental_dates->'quote_end'->>'month')::integer;
   v_end_day:=(v_rental_dates->'quote_end'->>'day')::integer;
   v_event_year:=extract(year from v_case.event_date)::integer;
   v_year_offset:=((v_end_month,v_end_day)<(v_start_month,v_start_day))::integer;

   select count(*),min(d.start_date),min(d.end_date)
     into v_matching_periods,v_matching_start,v_matching_end
     from generate_series(v_event_year-1,v_event_year) as y(start_year)
     cross join lateral (select make_date(y.start_year,v_start_month,1)+v_start_day-1 as start_date,
       make_date(y.start_year+v_year_offset,v_end_month,1)+v_end_day-1 as end_date) d
    where y.start_year>=1000 and y.start_year+v_year_offset<=9999
      and extract(month from d.start_date)=v_start_month and extract(month from d.end_date)=v_end_month
      and v_case.event_date between d.start_date and d.end_date;
   if v_matching_periods<>1 or v_matching_start::text is distinct from v_rental_dates->>'start'
      or v_matching_end::text is distinct from v_rental_dates->>'end'
   then raise exception 'invalid_contract'; end if;
 end if;

 if p_reply_binding->'formal_offer_ids' is distinct from (select coalesce(jsonb_agg(o.id::text order by o.id::text),'[]'::jsonb)
   from public.pa_contract_offers o where o.inquiry_id=p_case) then raise exception 'stale_confirmation_preview'; end if;
 if coalesce(char_length(btrim(v_case.event_name)),0)=0 or v_case.event_date is null
   or coalesce(char_length(btrim(v_case.venue)),0)=0
   or coalesce(char_length(btrim(v_case.request_summary)),0)=0
 then raise exception 'invalid_contract'; end if;

 v_state:=public.pa_v5_state(p_case);
 if v_state.revision<>p_expected_revision or v_state.current_estimate_revision_id<>p_estimate or v_state.estimate_change_state<>'ready' then raise exception 'commercial_state_changed'; end if;
 if exists(select 1 from public.pa_contracts where inquiry_id=p_case) then raise exception 'contract_already_accepted'; end if;
 if exists(select 1 from public.pa_contract_tokens t join public.pa_contract_offers o on o.id=t.offer_id where o.inquiry_id=p_case and t.state='active') then raise exception 'confirmation_already_active'; end if;
 -- The legacy guard remains explicit; a prepared-only estimate is not sent.
 if v_mode='LEGACY' and not (
   exists(select 1 from public.pa_estimate_delivery_evidence e where e.estimate_revision_id=p_estimate and e.inquiry_id=p_case
     and e.gmail_message_id<>'' and e.gmail_attachment_id<>'' and e.source_sent_at is not null)
   or exists(select 1 from public.pa_commercial_outbox x where x.inquiry_id=p_case and x.job_kind='estimate' and x.aggregate_id=p_estimate and x.state='sent'
     and x.provider_message_id is not null and x.provider_thread_id is not null)
   or exists(select 1 from public.pa_commercial_outbox x join public.pa_contract_offers o on o.id=x.aggregate_id
     where x.inquiry_id=p_case and o.inquiry_id=p_case and o.estimate_revision_id=p_estimate
       and o.snapshot->>'confirmation_mode'='DIRECT_CONFIRM_WITH_ESTIMATE' and x.job_kind='confirmation'
       and x.state='sent' and x.provider_message_id is not null and x.provider_thread_id is not null)
 ) then raise exception 'estimate_delivery_not_confirmed'; end if;
 if v_mode='LEGACY' and exists(select 1 from public.pa_commercial_outbox where inquiry_id=p_case and job_kind='estimate' and aggregate_id=p_estimate and state not in ('sent','cancelled')) then raise exception 'estimate_delivery_not_confirmed'; end if;
 if exists(select 1 from public.pa_commercial_outbox x where x.inquiry_id=p_case
   and (x.operation_id=p_operation
     or (x.job_kind='estimate' and x.aggregate_id=p_estimate)
     or (x.job_kind in ('confirmation','confirmation_reminder') and (x.aggregate_id=p_offer or exists(
       select 1 from public.pa_contract_offers o where o.id=x.aggregate_id
         and o.inquiry_id=p_case and o.estimate_revision_id=p_estimate))))
   and (x.state in ('processing','unknown') or x.delivery_state='unknown_after_provider_start'
     -- The existing replacement RPC cancels failed rows before calling here.
     -- That cancellation must not erase an ambiguous provider outcome.
     or ((x.state='failed' or (x.state='cancelled' and x.last_error_code='confirmation_revoked')) and x.provider_request_started
       and (not x.provider_response_received or x.provider_http_status>=500 or x.provider_http_status between 200 and 299))))
 then raise exception 'delivery_outcome_unresolved'; end if;

 select * into v_est from public.pa_estimate_revisions where id=p_estimate and inquiry_id=p_case;
 if not found then raise exception 'estimate_not_found'; end if;
 select * into v_doc from public.pa_commercial_documents where id=v_est.document_id and inquiry_id=p_case;
 if not found or v_doc.sha256<>encode(sha256(v_doc.content),'hex') or v_doc.mime_type<>'application/pdf' then raise exception 'document_identity_mismatch'; end if;

 v_contact:=coalesce(nullif(btrim(v_case.contact_name),''),nullif(btrim(v_case.customer_name),''));
 if v_contact is null then raise exception 'invalid_contract'; end if;
 v_display:=concat_ws(' ',nullif(btrim(v_case.organization_name),''),v_contact);
 v_event_time:=nullif(btrim(v_case.event_time),'');
 -- Select immutable, exact-revision sent evidence independently of guide state.
 select proof.sent_at into v_estimate_sent_at from (
   select e.source_sent_at as sent_at from public.pa_estimate_delivery_evidence e
     where e.inquiry_id=p_case and e.estimate_revision_id=p_estimate
       and e.gmail_message_id<>'' and e.gmail_attachment_id<>''
   union all
   select x.finished_at from public.pa_commercial_outbox x
     left join public.pa_contract_offers o on o.id=x.aggregate_id and o.inquiry_id=p_case
     where x.inquiry_id=p_case and x.state='sent'
       and x.provider_message_id is not null and x.provider_thread_id is not null
       and x.attachment_ids=array[v_doc.id]
       and ((x.job_kind='estimate' and x.aggregate_id=p_estimate)
         or (x.job_kind='confirmation' and o.estimate_revision_id=p_estimate
           and o.snapshot->>'confirmation_mode'='DIRECT_CONFIRM_WITH_ESTIMATE'
           and o.snapshot->'estimate'->>'document_id'=v_doc.id::text
           and o.snapshot->'estimate'->>'sha256'=v_doc.sha256))
 ) proof where proof.sent_at is not null order by proof.sent_at asc limit 1;
 if v_mode='DIRECT_CONFIRM_WITH_ESTIMATE' then
   if p_reply_binding->>'confirmation_mode' is distinct from v_mode
     or p_snapshot->'preview_binding'->>'case_updated_at' is null
     or (p_snapshot->'preview_binding'->>'case_updated_at')::timestamptz is distinct from v_case.updated_at
     or p_snapshot->'preview_binding'->>'estimate_id' is distinct from v_est.id::text
     or (p_snapshot->'preview_binding'->>'revision_number')::integer is distinct from v_est.revision_number
     or (p_snapshot->'preview_binding'->>'amount_minor')::bigint is distinct from v_est.amount_minor
     or p_snapshot->'preview_binding'->>'document_id' is distinct from v_doc.id::text
     or p_snapshot->'preview_binding'->>'filename' is distinct from v_doc.original_filename
     or p_snapshot->'preview_binding'->>'sha256' is distinct from v_doc.sha256
     or p_snapshot->'conditions' is distinct from v_est.conditions_snapshot
     or p_snapshot->'customer_acknowledgement'->>'estimate_revision_id' is distinct from v_est.id::text
     or (p_snapshot->'customer_acknowledgement'->>'amount_minor')::bigint is distinct from v_est.amount_minor
     or p_reply_binding->>'thread_id' is not null
   then raise exception 'stale_confirmation_preview'; end if;
   -- Supersede unsent estimate-only jobs under the same case lock. A single
   -- confirmation job supplies both delivery states and provider evidence.
   update public.pa_commercial_outbox set state='cancelled',delivery_state='cancelled',finished_at=v_now,
     last_error_code='estimate_presented_with_confirmation'
     where inquiry_id=p_case and job_kind='estimate' and aggregate_id=p_estimate and state in ('queued','failed');
 end if;

 select coalesce(max(version),0)+1 into v_version from public.pa_contract_offers where inquiry_id=p_case;
 v_expires:=(((v_now at time zone 'Asia/Tokyo')::date+7)::timestamp at time zone 'Asia/Tokyo');
 v_snapshot:=jsonb_build_object(
   'snapshot_schema_version','PA-FORMAL-V5-20260914-1',
   'presentation_version',6,
   'confirmation_mode',v_mode,
   'case',jsonb_build_object(
     'event_name',btrim(v_case.event_name),'event_date',v_case.event_date,'event_time',v_event_time,
     'venue',btrim(v_case.venue),'service_scope',btrim(v_case.request_summary)),
   'customer',jsonb_build_object(
     'organization',nullif(btrim(v_case.organization_name),''),'department',null,
     'contact_name',v_contact,'display_name',v_display),
   'estimate',jsonb_build_object(
     'estimate_id',v_est.id,'revision_number',v_est.revision_number,'amount_minor',v_est.amount_minor,
     'currency',v_est.currency,'original_filename',v_doc.original_filename,'document_id',v_doc.id,
     'mime_type',v_doc.mime_type,'sha256',v_doc.sha256,'sent_at',v_estimate_sent_at),
   'terms',jsonb_build_object(
     'contract_type',v_contract_type,'terms_title',p_snapshot->>'terms_title',
     'confirmation_title',p_snapshot->>'confirmation_title','terms_sha256',p_snapshot->>'terms_sha256',
     'cancellation_basis_date',p_snapshot->>'cancellation_basis_date','payment_basis_date',p_snapshot->>'payment_basis_date',
     'payment_nominal_due_date',p_snapshot->>'payment_nominal_due_date','payment_due_basis',p_snapshot->>'payment_due_basis',
     'payment_approval',p_snapshot->'payment_approval','rental_dates',v_rental_dates,
     'terms_version',p_snapshot->>'terms_version','payment_terms',p_snapshot->>'payment_terms',
     'payment_due_date',p_snapshot->>'payment_due_date','payment_summary',p_snapshot->>'payment_summary',
     'banking_day_treatment',p_snapshot->>'banking_day_treatment','transfer_fee_terms',p_snapshot->>'transfer_fee_terms',
     'cancellation_terms',p_snapshot->>'cancellation_terms','cancellation_bands',p_snapshot->'cancellation_bands',
     'weather_change_terms',p_snapshot->>'weather_change_terms','invoice_terms',p_snapshot->>'invoice_terms',
     'payment_consult_terms',p_snapshot->>'payment_consult_terms','business_terms',p_snapshot->>'business_terms',
     'other_terms_sections',p_snapshot->'other_terms_sections','terms_text',p_snapshot->>'terms_text'),
   'issuance',jsonb_build_object('issued_at',v_now,'expires_at',v_expires),
   'customer_acknowledgement',p_snapshot->'customer_acknowledgement',
   'conditions',p_snapshot->'conditions',
   -- Flat aliases are retained only for established internal/admin consumers.
   'event_name',btrim(v_case.event_name),'event_date',v_case.event_date,'recipient',btrim(p_recipient),
   'customer_name',v_display,'confirmer_name',v_contact,'amount',v_est.amount_minor,'amount_minor',v_est.amount_minor,
   'currency',v_est.currency,'order_scope',jsonb_build_object('performance_time',v_event_time,'venue',btrim(v_case.venue),'services',btrim(v_case.request_summary)),
   'request_summary',btrim(v_case.request_summary),'payment_due_date',p_snapshot->>'payment_due_date',
   'payment_summary',p_snapshot->>'payment_summary','payment_terms',p_snapshot->>'payment_terms',
   'cancellation_terms',p_snapshot->>'cancellation_terms','cancellation_bands',p_snapshot->'cancellation_bands',
   'business_terms',p_snapshot->>'business_terms','other_terms_sections',p_snapshot->'other_terms_sections',
   'terms_text',p_snapshot->>'terms_text',
   'quote',jsonb_build_object('filename',v_doc.original_filename,'mime_type',v_doc.mime_type,'sha256',v_doc.sha256,'size',octet_length(v_doc.content)),
   'related_documents','[]'::jsonb,'case_id',p_case,'contract_id',p_offer,'contract_version',v_version,
   'estimate_revision_id',p_estimate,'estimate_revision_number',v_est.revision_number,'estimate_sha256',v_doc.sha256,
   'issued_by',p_actor,'issued_at',v_now,'expires_at',v_expires
 );

 insert into public.pa_contract_offers(id,inquiry_id,version,issued_at,expires_at,issued_by,snapshot,snapshot_sha256,quote_pdf,quote_sha256,estimate_revision_id)
 values(p_offer,p_case,v_version,v_now,v_expires,p_actor,v_snapshot,encode(sha256(convert_to(v_snapshot::text,'UTF8')),'hex'),v_doc.content,v_doc.sha256,p_estimate);
 insert into public.pa_contract_tokens(offer_id,token_hash) values(p_offer,p_token_hash);
 insert into public.pa_commercial_outbox(id,inquiry_id,operation_id,job_kind,aggregate_id,recipient,subject,body_text,reply_binding,attachment_ids,secret_envelope)
 values(v_outbox,p_case,p_operation,'confirmation',p_offer,btrim(p_recipient),p_subject,p_body,p_reply_binding,array[v_doc.id],p_secret_envelope);
 perform public.paui132_store_confirmation_attachments(p_actor,p_case,v_outbox,p_files);
 insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details)
 values(p_case,p_actor,'formal_contract_issued',jsonb_build_object('contract_id',p_offer,'version',v_version,'estimate_revision_id',p_estimate,'snapshot_schema_version','PA-FORMAL-V5-20260914-1','operation_id',p_operation));
 return jsonb_build_object('id',p_offer,'version',v_version,'expires_at',v_expires,'outbox_id',v_outbox,'already_committed',false);
end $$;
revoke all on function public.paui164_issue_confirmation(uuid,uuid,bigint,uuid,uuid,uuid,text,text,jsonb,text,text,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.paui164_issue_confirmation(uuid,uuid,bigint,uuid,uuid,uuid,text,text,jsonb,text,text,text,jsonb,jsonb) to service_role;
commit;
