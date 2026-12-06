begin;

alter table public.pa_inquiries
  add column recontact_closed_at timestamptz,
  add constraint pa_inquiries_recontact_close_check check (recontact_closed_at is null or status='closed');

-- Existing browser roles keep their ordinary case grants. Changing the
-- recontact marker itself requires one of the guarded transactions.
create function public.paui124_guard_recontact_marker()
returns trigger language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if current_user in ('anon','authenticated','service_role') and
      ((tg_op='INSERT' and new.recontact_closed_at is not null)
       or (tg_op='UPDATE' and new.recontact_closed_at is distinct from old.recontact_closed_at))
  then raise exception 'recontact_not_eligible' using errcode='42501'; end if;
  return new;
end $$;
revoke all on function public.paui124_guard_recontact_marker() from public,anon,authenticated;
create trigger paui124_guard_recontact_marker
  before insert or update of recontact_closed_at on public.pa_inquiries
  for each row execute function public.paui124_guard_recontact_marker();

alter table public.pa_case_progress
  drop constraint pa_case_progress_close_reason_check,
  add constraint pa_case_progress_close_reason_check check (
    close_reason is null or close_reason in (
      'payment_received','schedule_unavailable','declined','cancelled','other_closed',
      'awaiting_customer_recontact'
    )
  );

-- Both transitions lock the case before checking commercial facts. Existing
-- commercial workflows use the same case row as their coordination point.
create function public.paui124_assert_no_commitment(p_case uuid)
returns void language plpgsql security invoker set search_path=pg_catalog,public as $$
begin
  if exists(select 1 from public.pa_case_progress where inquiry_id=p_case and (
       booking_confirmed_on is not null or formal_contract_id is not null or
       invoice_issued_on is not null or invoice_amount is not null or invoice_sent or close_reason='payment_received'))
     or exists(select 1 from public.pa_contract_offers where inquiry_id=p_case)
     or exists(select 1 from public.pa_contracts where inquiry_id=p_case)
     or exists(select 1 from public.pa_billings where inquiry_id=p_case)
     or exists(select 1 from public.pa_payment_records where inquiry_id=p_case)
     or exists(select 1 from public.pa_payment_adjustments where inquiry_id=p_case)
     or exists(select 1 from public.pa_portal_staff_links l join public.pa_portals p on p.id=l.portal_id
       where p.case_id=p_case and l.revoked_at is null)
     or exists(select 1 from public.pa_inquiry_audit where inquiry_id=p_case and
        action in ('payment_confirmed_and_closed','payment_confirmed_and_closed_v5','owner_payment_completion_confirmed'))
  then raise exception 'recontact_commitment_exists'; end if;
end $$;

create function public.paui124_close_for_recontact(
  p_actor uuid,p_case uuid,p_revision bigint,p_checked_at timestamptz,p_snapshot jsonb
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_case public.pa_inquiries%rowtype;
  v_progress public.pa_case_progress%rowtype;
  v_step smallint;
  v_revision bigint;
  v_closed timestamptz:=clock_timestamp();
begin
  perform public.pa_v5_assert_admin(p_actor);
  select * into v_case from public.pa_inquiries where id=p_case and deleted_at is null for update;
  if not found or v_case.revision is distinct from p_revision then raise exception 'recontact_case_changed'; end if;
  if v_case.status in ('closed','cancelled','declined','schedule_unavailable','schedule_confirmed','on_hold')
     or v_case.schedule_state<>'unconfirmed' or v_case.schedule_result_kind is not null
  then raise exception 'recontact_not_eligible'; end if;
  select * into v_progress from public.pa_case_progress where inquiry_id=p_case for update;
  if v_progress.closed_at is not null or v_progress.is_on_hold or v_progress.current_step>=9
  then raise exception 'recontact_not_eligible'; end if;
  perform public.paui124_assert_no_commitment(p_case);
  if p_checked_at is null or p_checked_at < v_closed - interval '2 minutes' or p_checked_at > v_closed + interval '5 seconds'
     or jsonb_typeof(p_snapshot) is distinct from 'object'
     or (select count(*) from jsonb_object_keys(p_snapshot)) not between 1 and 30
     or length(p_snapshot::text)>160000
     or exists (select 1 from jsonb_each(p_snapshot) entry where jsonb_typeof(entry.value) <> 'array')
     or exists (select 1 from public.pa_gmail_thread_links l where l.inquiry_id=p_case
       and l.conversation_role in ('primary_conversation','secondary_conversation')
       and not p_snapshot ? l.gmail_thread_id)
     or exists (select 1 from jsonb_object_keys(p_snapshot) thread where not exists
       (select 1 from public.pa_gmail_thread_links l where l.inquiry_id=p_case and l.gmail_thread_id=thread
         and l.conversation_role in ('primary_conversation','secondary_conversation')))
  then raise exception 'recontact_mail_check_changed'; end if;
  if exists(select 1 from public.pa_gmail_message_index m where m.inquiry_id=p_case
      and p_snapshot ? m.gmail_thread_id and m.direction='inbound' and m.received_at>=p_checked_at
      and not (p_snapshot->m.gmail_thread_id) ? m.gmail_message_id)
  then raise exception 'recontact_new_reply'; end if;

  v_step:=coalesce(v_progress.current_step,public.initial_pa_workflow_step(v_case.status));
  update public.pa_inquiries set status='closed',recontact_closed_at=v_closed where id=p_case returning revision into v_revision;
  -- Common inquiries deliberately have no PA workflow row. Keep their initial
  -- phase in the audit without bypassing the PA child-table guard.
  if v_case.case_type='PA_EVENT' then
    update public.pa_case_progress set current_step=v_step,close_reason='awaiting_customer_recontact',
      closed_from_step=v_step,closed_at=v_closed,updated_at=v_closed,updated_by=p_actor where inquiry_id=p_case;
  end if;
  insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,occurred_at,details)
    values(p_case,p_actor,'case_closed_for_recontact',v_closed,jsonb_build_object(
      'reason','awaiting_customer_recontact','previous_status',v_case.status,'previous_step',v_step,'closed_revision',v_revision,
      'checked_at',p_checked_at,'mail_snapshot',p_snapshot));
  return jsonb_build_object('state','closed','inquiry_id',p_case,'revision',v_revision);
end $$;

create function public.paui124_reopen_from_reply(
  p_actor uuid,p_case uuid,p_revision bigint,p_thread text,p_message text,p_received_at timestamptz
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_case public.pa_inquiries%rowtype;
  v_progress public.pa_case_progress%rowtype;
  v_close jsonb;
  v_revision bigint;
  v_now timestamptz:=clock_timestamp();
begin
  perform public.pa_v5_assert_admin(p_actor);
  select * into v_case from public.pa_inquiries where id=p_case and deleted_at is null for update;
  if not found or v_case.status<>'closed' or v_case.recontact_closed_at is null or v_case.revision is distinct from p_revision then
    return jsonb_build_object('state','unchanged');
  end if;
  select * into v_progress from public.pa_case_progress where inquiry_id=p_case for update;
  if (v_case.case_type='PA_EVENT' and (v_progress.close_reason is distinct from 'awaiting_customer_recontact'
       or v_progress.closed_at is distinct from v_case.recontact_closed_at
       or v_progress.updated_at is distinct from v_case.recontact_closed_at))
     or v_progress.is_on_hold or v_case.schedule_state<>'unconfirmed'
     or v_case.schedule_result_kind is not null then return jsonb_build_object('state','unchanged'); end if;
  select details into v_close from public.pa_inquiry_audit where inquiry_id=p_case and action='case_closed_for_recontact'
    and occurred_at=v_case.recontact_closed_at and details->>'closed_revision'=p_revision::text
    and details->>'reason'='awaiting_customer_recontact';
  if not found or (v_case.case_type='PA_EVENT' and v_progress.current_step is distinct from (v_close->>'previous_step')::smallint) then
    raise exception 'recontact_case_changed';
  end if;
  perform public.paui124_assert_no_commitment(p_case);
  if p_received_at is null or p_received_at < (v_close->>'checked_at')::timestamptz
     or (not (v_close->'mail_snapshot') ? p_thread and p_received_at < v_case.recontact_closed_at)
     or coalesce((v_close->'mail_snapshot'->p_thread) ? p_message,false)
     or exists(select 1 from public.pa_inquiry_audit where inquiry_id=p_case and action='case_reopened_from_reply'
       and details->>'gmail_message_id'=p_message)
     or not exists(select 1 from public.pa_gmail_message_index m join public.pa_gmail_thread_links l
       on l.inquiry_id=m.inquiry_id and l.gmail_thread_id=m.gmail_thread_id
       where m.inquiry_id=p_case and m.gmail_thread_id=p_thread and m.gmail_message_id=p_message
       and m.direction='inbound' and m.received_at=p_received_at and lower(m.from_address)=lower(v_case.email)
       and l.conversation_role in ('primary_conversation','secondary_conversation'))
  then return jsonb_build_object('state','unchanged'); end if;

  update public.pa_inquiries set status='needs_confirmation',recontact_closed_at=null where id=p_case returning revision into v_revision;
  if v_case.case_type='PA_EVENT' then
    update public.pa_case_progress set current_step=(v_close->>'previous_step')::smallint,close_reason=null,
      closed_from_step=null,closed_at=null,updated_at=v_now,updated_by=p_actor where inquiry_id=p_case;
  end if;
  insert into public.pa_case_mail_attention(inquiry_id,attention_state,last_seen_inbound_at,updated_at)
    values(p_case,'new_customer_reply',p_received_at,v_now)
    on conflict(inquiry_id) do update set attention_state='new_customer_reply',
      last_seen_inbound_at=excluded.last_seen_inbound_at,last_sync_error=null,
      updated_at=greatest(excluded.updated_at,pa_case_mail_attention.updated_at+interval '1 millisecond');
  insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details)
    values(p_case,p_actor,'case_reopened_from_reply',jsonb_build_object(
      'gmail_message_id',p_message,'gmail_thread_id',p_thread,'received_at',p_received_at,
      'closure_revision',p_revision,'closure_at',v_case.recontact_closed_at,
      'previous_status',v_close->>'previous_status','restored_step',v_close->'previous_step'));
  return jsonb_build_object('state','reopened','inquiry_id',p_case,'revision',v_revision);
end $$;

revoke all on function public.paui124_assert_no_commitment(uuid) from public,anon,authenticated;
revoke all on function public.paui124_close_for_recontact(uuid,uuid,bigint,timestamptz,jsonb) from public,anon,authenticated;
revoke all on function public.paui124_reopen_from_reply(uuid,uuid,bigint,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.paui124_close_for_recontact(uuid,uuid,bigint,timestamptz,jsonb),
  public.paui124_reopen_from_reply(uuid,uuid,bigint,text,text,timestamptz) to service_role;

commit;
