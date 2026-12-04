begin;

create function public.paui114_reopen_paid_case(
  p_actor uuid,p_case uuid,p_billing uuid,p_expected_revision bigint,p_operation uuid,p_reason text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_case public.pa_inquiries%rowtype;
  v_state public.pa_case_commercial_state%rowtype;
  v_progress public.pa_case_progress%rowtype;
  v_bill public.pa_billings%rowtype;
  v_reason text:=btrim(coalesce(p_reason,''));
  v_previous jsonb;
  v_previous_actor uuid;
  v_restored_status text;
begin
  perform public.pa_v5_assert_admin(p_actor);
  if p_operation is null or char_length(v_reason) not between 1 and 2000 then
    raise exception 'reopen_reason_required';
  end if;
  select * into v_case from public.pa_inquiries where id=p_case and deleted_at is null for update;
  if not found or v_case.case_type<>'PA_EVENT' then raise exception 'case_unavailable'; end if;
  select * into v_state from public.pa_case_commercial_state where inquiry_id=p_case for update;
  if not found then raise exception 'case_reopen_not_allowed'; end if;

  select a.details,a.actor_user_id into v_previous,v_previous_actor from public.pa_inquiry_audit a
    where a.inquiry_id=p_case and a.action='case_reopened_v5' and a.details->>'operation_id'=p_operation::text
    order by a.occurred_at desc limit 1;
  if found then
    if v_previous_actor is distinct from p_actor or v_previous->>'reason' is distinct from v_reason
       or v_previous->>'billing_id' is distinct from p_billing::text
       or v_previous->>'previous_revision' is distinct from p_expected_revision::text then
      raise exception 'idempotency_payload_mismatch';
    end if;
    return jsonb_build_object('state','reopened','billing_id',p_billing,
      'revision',(v_previous->>'previous_revision')::bigint+1,'already_committed',true);
  end if;
  if v_state.revision is distinct from p_expected_revision then raise exception 'billing_revision_changed'; end if;
  select * into v_progress from public.pa_case_progress where inquiry_id=p_case for update;
  if v_case.status<>'closed' or v_progress.is_on_hold is distinct from false or v_progress.close_reason is distinct from 'payment_received'
    or v_progress.closed_at is null or v_state.closed_operation_id is null
    or not exists(select 1 from public.pa_inquiry_audit a where a.inquiry_id=p_case
      and a.action in ('payment_confirmed_and_closed','payment_confirmed_and_closed_v5')
      and a.details->>'operation_id'=v_state.closed_operation_id::text and a.details->>'billing_id'=p_billing::text
      and a.occurred_at=v_progress.closed_at)
    or not exists(select 1 from public.pa_contracts c where c.inquiry_id=p_case) then
    raise exception 'case_reopen_not_allowed';
  end if;
  select * into v_bill from public.pa_billings where id=p_billing and inquiry_id=p_case for update;
  if not found or v_bill.state<>'paid'
    or exists(select 1 from public.pa_billings b where b.inquiry_id=p_case and b.state='open') then
    raise exception 'case_reopen_not_allowed';
  end if;

  -- A V5 contract does not establish that a schedule-result email was sent.
  -- Restore that older workflow state only with its own recorded evidence.
  v_restored_status:=case when exists(
    select 1 from public.pa_email_deliveries d
    where d.id=v_case.schedule_result_delivery_id and d.inquiry_id=p_case
      and d.message_type='schedule_result_confirmed' and d.status='sent'
      and d.sent_at is not null and d.gmail_message_id is not null
  ) then 'schedule_confirmed' else 'reviewing' end;
  -- The generic editor rejects reopening a paid close. Only this transaction
  -- clears the marker after validating the closure, billing and agreement.
  update public.pa_case_progress set close_reason=null where inquiry_id=p_case;
  update public.pa_inquiries set status=v_restored_status where id=p_case;
  update public.pa_case_progress set current_step=coalesce(v_progress.closed_from_step,13),
    close_reason=null,closed_from_step=null,closed_at=null,updated_at=now(),updated_by=p_actor where inquiry_id=p_case;
  update public.pa_billings set state='open',updated_at=now() where id=p_billing;
  update public.pa_case_commercial_state set closed_operation_id=null,reopen_operation_id=p_operation,
    reopened_at=now(),revision=revision+1,updated_at=now(),updated_by=p_actor where inquiry_id=p_case;
  insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details)
    values(p_case,p_actor,'case_reopened_v5',jsonb_build_object('reason',v_reason,'operation_id',p_operation,
      'billing_id',p_billing,'previous_revision',p_expected_revision,'previous_close_operation_id',v_state.closed_operation_id,
      'restored_case_status',v_restored_status,
      'payments_preserved',true,'contract_preserved',true));
  return jsonb_build_object('state','reopened','billing_id',p_billing,'revision',p_expected_revision+1,'already_committed',false);
end $$;

revoke all on function public.paui114_reopen_paid_case(uuid,uuid,uuid,bigint,uuid,text) from public,anon,authenticated;
grant execute on function public.paui114_reopen_paid_case(uuid,uuid,uuid,bigint,uuid,text) to service_role;

commit;
