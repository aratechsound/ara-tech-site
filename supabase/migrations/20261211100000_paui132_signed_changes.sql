-- Candidate: signed change amounts, while preserving positive pre-contract estimates.
begin;
alter table public.pa_estimate_revisions drop constraint pa_estimate_revisions_amount_minor_check;
alter table public.pa_estimate_revisions add constraint paui132_estimate_amount_by_series_check
  check ((series='pre_contract' and amount_minor>0) or
         (series='change_order' and amount_minor between -9999999999 and 9999999999));
create or replace function public.pa_v5_create_change_proposal(
  p_actor uuid,p_case uuid,p_expected_revision bigint,p_operation uuid,p_contract uuid,p_estimate uuid,p_document uuid,
  p_filename text,p_content_base64 text,p_sha256 text,p_amount_minor bigint,p_currency text,p_tax_basis text,p_conditions jsonb,
  p_recipient text,p_subject text,p_body text,p_reply_binding jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_state public.pa_case_commercial_state%rowtype; v_existing public.pa_change_orders%rowtype; v_bytes bytea; v_number integer; v_revision uuid:=p_estimate; v_change uuid:=gen_random_uuid(); v_outbox uuid:=gen_random_uuid(); v_total numeric;
begin
  perform public.pa_v5_assert_admin(p_actor);
  select * into v_existing from public.pa_change_orders where operation_id=p_operation;
  if found then
    if v_existing.inquiry_id<>p_case or v_existing.contract_id<>p_contract or v_existing.estimate_revision_id<>p_estimate then raise exception 'idempotency_payload_mismatch'; end if;
    return jsonb_build_object('id',v_existing.id,'estimate_revision_id',v_existing.estimate_revision_id,'already_committed',true);
  end if;
  if p_operation is null or p_amount_minor is null or p_amount_minor not between -9999999999 and 9999999999 or p_currency !~ '^[A-Z]{3}$' or p_tax_basis not in ('tax_included','tax_excluded','tax_exempt') or jsonb_typeof(p_conditions)<>'object' or jsonb_typeof(p_reply_binding)<>'object' then raise exception 'invalid_change_proposal'; end if;
  perform 1 from public.pa_inquiries where id=p_case and case_type='PA_EVENT' and deleted_at is null
    and status not in ('closed','cancelled','declined','schedule_unavailable','on_hold') for update;
  if not found then raise exception 'case_unavailable'; end if;
  v_state:=public.pa_v5_state(p_case); if v_state.revision<>p_expected_revision then raise exception 'commercial_state_changed'; end if;
  select coalesce((snapshot->>'amount_minor')::numeric,(snapshot->'estimate'->>'amount_minor')::numeric)
    into v_total from public.pa_contracts where id=p_contract and inquiry_id=p_case;
  if not found or v_total is null then raise exception 'contract_not_found'; end if;
  select v_total+coalesce(sum(agreed_amount_minor),0)+p_amount_minor into v_total
    from public.pa_change_orders where inquiry_id=p_case and contract_id=p_contract and state='agreed';
  if v_total<0 or v_total>9999999999 then raise exception 'invalid_change_proposal'; end if;
  if exists(select 1 from public.pa_billings where inquiry_id=p_case and state='paid') then raise exception 'change_after_billing_not_allowed'; end if;
  -- Do not change the basis while an earlier invoice can still be sent or has an ambiguous provider outcome.
  if exists(select 1 from public.pa_commercial_outbox x where x.inquiry_id=p_case and x.job_kind='invoice'
    and (x.state in ('queued','processing','unknown','failed') or x.delivery_state='unknown_after_provider_start'
      or (x.state='cancelled' and x.provider_request_started and
        (not x.provider_response_received or x.provider_http_status>=500 or x.provider_http_status between 200 and 299))))
  then raise exception 'delivery_outcome_unresolved'; end if;
  if exists(select 1 from public.pa_change_orders where inquiry_id=p_case and state in ('proposal','customer_acknowledged')) then raise exception 'change_proposal_already_active'; end if;
  v_bytes:=decode(p_content_base64,'base64'); if p_document is null or p_estimate is null or encode(sha256(v_bytes),'hex')<>p_sha256 then raise exception 'document_identity_mismatch'; end if;
  select coalesce(max(revision_number),0)+1 into v_number from public.pa_estimate_revisions where inquiry_id=p_case and series='change_order';
  insert into public.pa_commercial_documents(id,inquiry_id,document_kind,source_kind,original_filename,mime_type,content,sha256,created_by)
    values(p_document,p_case,'change_proposal','private_upload',p_filename,'application/pdf',v_bytes,p_sha256,p_actor);
  insert into public.pa_estimate_revisions(id,inquiry_id,revision_number,series,parent_contract_id,document_id,amount_minor,currency,tax_basis,conditions_snapshot,source_kind,lifecycle,issued_by,operation_id)
    values(v_revision,p_case,v_number,'change_order',p_contract,p_document,p_amount_minor,p_currency,p_tax_basis,p_conditions,'managed_send','issued',p_actor,p_operation);
  insert into public.pa_change_orders(id,inquiry_id,contract_id,estimate_revision_id,state,operation_id,created_by,proposal_document_id)
    values(v_change,p_case,p_contract,v_revision,'proposal',p_operation,p_actor,p_document);
  insert into public.pa_commercial_outbox(id,inquiry_id,operation_id,job_kind,aggregate_id,recipient,subject,body_text,reply_binding,attachment_ids)
    values(v_outbox,p_case,p_operation,'change_proposal',v_change,p_recipient,p_subject,p_body,p_reply_binding,array[p_document]);
  update public.pa_case_commercial_state set estimate_change_state='post_contract_change',unresolved_changes=true,
    settlement_state='unsettled',final_settlement_minor=null,settlement_operation_id=null,revision=revision+1,updated_at=now(),updated_by=p_actor where inquiry_id=p_case returning * into v_state;
  insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details) values(p_case,p_actor,'change_proposal_issued',jsonb_build_object('change_order_id',v_change,'estimate_revision_id',v_revision,'contract_id',p_contract,'amount_minor',p_amount_minor,'operation_id',p_operation));
  return jsonb_build_object('id',v_change,'estimate_revision_id',v_revision,'outbox_id',v_outbox,'revision_number',v_number,'already_committed',false);
end $$;

create or replace function public.pa_v5_record_change_agreement(p_actor uuid,p_case uuid,p_change uuid,p_expected_revision bigint,p_operation uuid,p_evidence jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_state public.pa_case_commercial_state%rowtype; v_change public.pa_change_orders%rowtype; v_amount bigint; v_total numeric;
begin
  perform public.pa_v5_assert_admin(p_actor);
  if p_operation is null or jsonb_typeof(p_evidence)<>'object' or coalesce(p_evidence->>'source','') not in ('customer_email','phone_record','signed_document') or char_length(btrim(coalesce(p_evidence->>'reference',''))) not between 1 and 500 then raise exception 'change_agreement_evidence_required'; end if;
  perform 1 from public.pa_inquiries where id=p_case and case_type='PA_EVENT' and deleted_at is null
    and status not in ('closed','cancelled','declined','schedule_unavailable','on_hold') for update;
  if not found then raise exception 'case_unavailable'; end if;
  v_state:=public.pa_v5_state(p_case);
  select * into v_change from public.pa_change_orders where id=p_change and inquiry_id=p_case for update; if not found then raise exception 'change_proposal_not_found'; end if;
  if v_change.agreement_operation_id=p_operation and v_change.state='agreed' then
    if v_change.agreement_evidence is distinct from p_evidence or v_change.agreed_by is distinct from p_actor
      then raise exception 'idempotency_payload_mismatch'; end if;
    return jsonb_build_object('id',v_change.id,'state','agreed','agreed_amount_minor',v_change.agreed_amount_minor,'already_committed',true);
  end if;
  if v_state.revision<>p_expected_revision then raise exception 'commercial_state_changed'; end if;
  if v_change.agreement_operation_id is not null and v_change.agreement_operation_id<>p_operation then raise exception 'change_already_agreed'; end if;
  if v_change.state not in ('proposal','customer_acknowledged') then raise exception 'change_not_agreeable'; end if;
  if not exists(select 1 from public.pa_commercial_outbox where aggregate_id=p_change and job_kind='change_proposal' and state='sent' and inquiry_id=p_case
      and provider_message_id is not null and provider_thread_id is not null)
    or exists(select 1 from public.pa_commercial_outbox where aggregate_id=p_change and job_kind='change_proposal' and state<>'sent') then raise exception 'change_proposal_not_sent'; end if;
  select amount_minor into v_amount from public.pa_estimate_revisions where id=v_change.estimate_revision_id and inquiry_id=p_case;
  select coalesce((snapshot->>'amount_minor')::numeric,(snapshot->'estimate'->>'amount_minor')::numeric)
    into v_total from public.pa_contracts where id=v_change.contract_id and inquiry_id=p_case;
  if not found or v_total is null or v_amount is null then raise exception 'invalid_change_proposal'; end if;
  select v_total+coalesce(sum(agreed_amount_minor),0)+v_amount into v_total
    from public.pa_change_orders where inquiry_id=p_case and contract_id=v_change.contract_id and state='agreed';
  if v_total<0 or v_total>9999999999 then raise exception 'invalid_change_proposal'; end if;
  update public.pa_change_orders set state='agreed',agreement_evidence=p_evidence,agreed_amount_minor=v_amount,agreement_operation_id=p_operation,agreed_at=now(),agreed_by=p_actor,updated_at=now() where id=p_change returning * into v_change;
  update public.pa_case_commercial_state set unresolved_changes=false,revision=revision+1,updated_at=now(),updated_by=p_actor where inquiry_id=p_case returning * into v_state;
  insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details) values(p_case,p_actor,'change_agreement_recorded',jsonb_build_object('change_order_id',p_change,'contract_id',v_change.contract_id,'agreed_amount_minor',v_amount,'evidence',p_evidence,'operation_id',p_operation));
  return jsonb_build_object('id',p_change,'state','agreed','agreed_amount_minor',v_amount,'revision',v_state.revision,'already_committed',false);
end $$;
commit;
