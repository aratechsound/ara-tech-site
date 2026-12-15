-- PAUI-143 R01 candidate: serialize reply reservations with case completion.
-- Existing ledger rows remain unchanged; unresolved outcomes are not assumed unsent.
begin;
-- Rows exist only for attempts created under the new protocol. Missing rows
-- on historical attempts remain unknown; they are never backfilled as safe.
create table public.paui144_reply_dispatch (
  operation_key text primary key references public.pa_mail_send_attempts(operation_key) on delete restrict,
  state text not null check (state in ('reserved','started','cancelled')),
  updated_at timestamptz not null default now()
);
alter table public.paui144_reply_dispatch enable row level security;
revoke all on public.paui144_reply_dispatch from public,anon,authenticated,service_role;

-- Old APIs inserted ordinary replies directly as service_role. Such inserts
-- cannot establish the dispatch protocol. Keep outbox-bound inserts available;
-- the authenticated reservation functions execute under their owner instead.
create function public.paui144_guard_direct_reply_insert()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if current_user = 'service_role' and new.outbox_id is null then
    raise exception 'reply_protocol_required';
  end if;
  return new;
end $$;
create trigger paui144_guard_direct_reply_insert
before insert on public.pa_mail_send_attempts for each row
execute function public.paui144_guard_direct_reply_insert();

create function public.paui143_reserve_reply_core(p_attempt jsonb, p_allow_closed boolean)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  candidate public.pa_mail_send_attempts%rowtype;
  existing public.pa_mail_send_attempts%rowtype;
begin
  candidate := jsonb_populate_record(null::public.pa_mail_send_attempts, p_attempt);
  if p_attempt->>'paui144_protocol' is distinct from '1'
    or candidate.outbox_id is not null or candidate.operation_key is null
    or (candidate.confirmation_fingerprint is not null and candidate.operation_key is distinct from candidate.lookup_key)
    or candidate.inquiry_id is null or candidate.actor_id is null
    or candidate.reply_audit_details is null then
    return 'conflict';
  end if;

  -- Match the row lock used by business completion. A stale open-case
  -- dispatch must not create a reservation after the case has closed.
  perform 1 from public.pa_inquiries where id=candidate.inquiry_id
    and deleted_at is null and (p_allow_closed or status <> 'closed') for update;
  if not found then return 'conflict'; end if;

  -- A new confirmation for a case cannot overtake a delivery whose
  -- provider outcome remains unproven.
  perform pg_advisory_xact_lock(hashtextextended(candidate.inquiry_id::text, 0));
  select * into existing from public.pa_mail_send_attempts
    where operation_key = candidate.operation_key;
  if found then
    if existing.inquiry_id = candidate.inquiry_id and existing.actor_id = candidate.actor_id
      and existing.confirmation_fingerprint is not distinct from candidate.confirmation_fingerprint then
      return 'existing';
    end if;
    return 'conflict';
  end if;
  if candidate.lookup_key is not null and exists (
    select 1 from public.pa_mail_send_attempts
    where inquiry_id = candidate.inquiry_id and actor_id = candidate.actor_id and lookup_key = candidate.lookup_key
  ) then
    return 'conflict';
  end if;

  if exists (
    select 1 from public.pa_mail_send_attempts as a
    left join public.pa_mail_send_results as r
      on r.operation_key = a.operation_key and r.state = 'sent' and (a.thread_id is null or r.gmail_thread_id = a.thread_id)
    left join public.paui144_reply_dispatch as d on d.operation_key=a.operation_key
    where a.inquiry_id = candidate.inquiry_id and a.outbox_id is null and r.operation_key is null
      and d.state is distinct from 'cancelled'
  ) then
    return 'unresolved';
  end if;

  insert into public.pa_mail_send_attempts (
    operation_key, inquiry_id, actor_id, lookup_key, rfc_message_id, envelope_hash, thread_id,
    reply_audit_details, confirmation_fingerprint
  ) values (
    candidate.operation_key, candidate.inquiry_id, candidate.actor_id, candidate.lookup_key,
    candidate.rfc_message_id, candidate.envelope_hash, candidate.thread_id,
    candidate.reply_audit_details, candidate.confirmation_fingerprint
  );
  insert into public.paui144_reply_dispatch(operation_key,state) values(candidate.operation_key,'reserved');
  return 'created';
end;
$$;

create or replace function public.paui114_reserve_confirmed_reply(p_attempt jsonb)
returns text language sql security definer set search_path=pg_catalog,public as $$
 select public.paui143_reserve_reply_core(p_attempt,false)
$$;

create or replace function public.paui139_reserve_closed_reply(p_actor uuid,p_case uuid,p_message text,p_attempt jsonb)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_decision text; v_operation text;
begin
  perform public.pa_v5_assert_admin(p_actor);
  if p_attempt->>'actor_id' is distinct from p_actor::text or p_attempt->>'inquiry_id' is distinct from p_case::text then raise exception 'invalid_mail_attempt'; end if;
  v_operation=p_attempt->>'operation_key';
  perform 1 from public.pa_inquiries where id=p_case and status='closed' and deleted_at is null for update;
  if not found then raise exception 'reply_case_closed'; end if;
  perform public.paui139_authorize_closed_reply(p_actor,p_case,p_message);
  v_decision=public.paui143_reserve_reply_core(p_attempt,true);
  if v_decision='created' then perform public.paui139_claim_closed_reply_send(p_actor,p_case,p_message,v_operation); end if;
  return v_decision;
end $$;

-- Only a successful transition may start provider delivery. A repeated call
-- after an ambiguous response never authorizes a second provider request.
create function public.paui144_begin_reply(p_actor uuid,p_case uuid,p_operation text)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_state text;
begin
 perform public.pa_v5_assert_admin(p_actor);
 perform 1 from public.pa_inquiries where id=p_case and deleted_at is null for update;
 if not found then raise exception 'reply_case_closed'; end if;
 update public.paui144_reply_dispatch d set state='started',updated_at=now()
  from public.pa_mail_send_attempts a
  where d.operation_key=p_operation and a.operation_key=d.operation_key
    and a.inquiry_id=p_case and a.actor_id=p_actor and d.state='reserved'
  returning d.state into v_state;
 if not found then return 'not_started'; end if;
 return v_state;
end $$;

create function public.paui144_cancel_reply(p_actor uuid,p_case uuid,p_operation text)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_state text;
begin
 perform public.pa_v5_assert_admin(p_actor);
 perform 1 from public.pa_inquiries where id=p_case and deleted_at is null for update;
 if not found then raise exception 'reply_case_closed'; end if;
 select d.state into v_state from public.paui144_reply_dispatch d
  join public.pa_mail_send_attempts a on a.operation_key=d.operation_key
  where d.operation_key=p_operation and a.inquiry_id=p_case and a.actor_id=p_actor for update of d;
 if not found then return 'unknown'; end if;
 if v_state='cancelled' then return 'cancelled'; end if;
 if v_state<>'reserved' then return 'unknown'; end if;
 update public.paui144_reply_dispatch set state='cancelled',updated_at=now() where operation_key=p_operation;
 update public.paui139_closed_reply_action set dispatch_operation=null,updated_at=now()
   where inquiry_id=p_case and dispatch_operation=p_operation;
 insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details)
  values(p_case,p_actor,'paui144_reply_cancelled_before_start',jsonb_build_object('operation_key',p_operation));
 return 'cancelled';
end $$;

create function public.paui144_reply_status(p_actor uuid,p_case uuid,p_operation text)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_state text;
begin
 perform public.pa_v5_assert_admin(p_actor);
 select d.state into v_state from public.paui144_reply_dispatch d
  join public.pa_mail_send_attempts a on a.operation_key=d.operation_key
  where a.inquiry_id=p_case and a.actor_id=p_actor and d.operation_key=p_operation;
 return coalesce(v_state,'unknown');
end $$;

create or replace function public.paui133_close_business_case(p_actor uuid,p_case uuid,p_expected_revision bigint,p_operation uuid,
 p_business_outcome text,p_no_payment_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_case public.pa_inquiries%rowtype;v_state public.pa_case_commercial_state%rowtype;
 v_basis public.paui133_payment_basis%rowtype;v_previous public.pa_inquiry_audit%rowtype;v_progress public.pa_case_progress%rowtype;
begin
 perform public.pa_v5_assert_admin(p_actor);
 if p_operation is null or p_expected_revision is null or p_expected_revision<0 or p_business_outcome not in ('completed','cancelled')
  or char_length(coalesce(p_no_payment_reason,''))>2000 then raise exception 'invalid_business_completion';end if;
 select * into v_case from public.pa_inquiries where id=p_case and deleted_at is null for update;
 if not found then raise exception 'case_unavailable';end if;
 select * into v_previous from public.pa_inquiry_audit where inquiry_id=p_case and action='paui133_business_closed' and details->>'operation_id'=p_operation::text;
 if found then
  if v_previous.actor_user_id is distinct from p_actor or v_previous.details->>'business_outcome' is distinct from p_business_outcome
   or v_previous.details->>'basis_revision' is distinct from p_expected_revision::text
   or v_previous.details->>'no_payment_reason' is distinct from nullif(btrim(coalesce(p_no_payment_reason,'')),'')
  then raise exception 'idempotency_payload_mismatch';end if;
  return jsonb_build_object('state','closed','already_committed',true);
 end if;
 if v_case.status in ('closed','declined','schedule_unavailable','on_hold') or (v_case.status='cancelled') is distinct from (p_business_outcome='cancelled')
 then raise exception 'case_not_ready_to_close';end if;
 select * into v_progress from public.pa_case_progress where inquiry_id=p_case for update;
 if not found or v_progress.is_on_hold is distinct from false then raise exception 'case_not_ready_to_close';end if;
 v_state:=public.pa_v5_state(p_case);
 if v_state.unresolved_changes then raise exception 'unresolved_change_orders';end if;
 if exists(select 1 from public.pa_case_mail_attention a where a.inquiry_id=p_case
     and (a.attention_state in ('new_customer_reply','ara_reply_pending') or a.last_sync_error is not null))
   or (exists(select 1 from public.pa_gmail_thread_links l where l.inquiry_id=p_case)
     and not exists(select 1 from public.pa_case_mail_attention a where a.inquiry_id=p_case))
 then raise exception 'case_attention_unresolved';end if;
 -- An ordinary reply uses a separate send-once ledger from the commercial outbox.
 -- The case row lock serializes this check with both reply reservation paths.
 if exists (select 1 from public.pa_mail_send_attempts a
   left join public.pa_mail_send_results r on r.operation_key=a.operation_key
     and r.state='sent' and (a.thread_id is null or r.gmail_thread_id=a.thread_id)
   left join public.paui144_reply_dispatch d on d.operation_key=a.operation_key
   where a.inquiry_id=p_case and a.outbox_id is null and r.operation_key is null
     and d.state is distinct from 'cancelled')
 then raise exception 'delivery_outcome_unresolved'; end if;
 if exists(select 1 from public.pa_commercial_outbox where inquiry_id=p_case and (state in ('queued','processing','unknown') or delivery_state='unknown_after_provider_start'))
 then raise exception 'delivery_outcome_unresolved';end if;
 select * into v_basis from public.paui133_payment_basis where inquiry_id=p_case for update;
 if coalesce(v_basis.revision,0)<>p_expected_revision then raise exception 'payment_basis_changed';end if;
 if v_basis.inquiry_id is not null then
  if v_basis.status<>'confirmed' or nullif(btrim(coalesce(p_no_payment_reason,'')),'') is not null then raise exception 'payment_confirmation_review_required';end if;
 elsif char_length(btrim(coalesce(p_no_payment_reason,''))) not between 1 and 2000
    or exists(select 1 from public.pa_payment_records where inquiry_id=p_case)
 then raise exception 'payment_confirmation_review_required';end if;
 if v_state.settlement_state='difference_review' and v_basis.inquiry_id is not null and not exists(
  select 1 from public.paui133_payment_basis_events e where e.id=v_basis.confirmation_event_id and e.inquiry_id=p_case
   and e.event_kind='confirmed' and e.evidence->>'legacy_settlement_reviewed'='true'
   and e.evidence->>'legacy_state_revision'=v_state.revision::text and nullif(btrim(e.reason),'') is not null)
 then raise exception 'unresolved_legacy_settlement';end if;
 update public.pa_case_progress set close_reason=case when p_business_outcome='cancelled' then 'cancelled' else 'other_closed' end,
  closed_from_step=least(current_step,13),closed_at=now(),updated_at=now(),updated_by=p_actor where inquiry_id=p_case;
 perform set_config('ara_tech.paui133_close_case',p_case::text,true);
 update public.pa_inquiries set status='closed' where id=p_case;
 insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details)
 values(p_case,p_actor,'paui133_business_closed',jsonb_build_object('operation_id',p_operation,'business_outcome',p_business_outcome,
  'basis_revision',p_expected_revision,'confirmation_event_id',v_basis.confirmation_event_id,'no_payment_reason',nullif(btrim(coalesce(p_no_payment_reason,'')),'')));
 return jsonb_build_object('state','closed','already_committed',false);
end $$;

revoke all on function public.paui143_reserve_reply_core(jsonb,boolean) from public,anon,authenticated,service_role;
revoke all on function public.paui144_begin_reply(uuid,uuid,text),public.paui144_cancel_reply(uuid,uuid,text),public.paui144_reply_status(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.paui144_begin_reply(uuid,uuid,text),public.paui144_cancel_reply(uuid,uuid,text),public.paui144_reply_status(uuid,uuid,text) to service_role;
revoke all on function public.paui114_reserve_confirmed_reply(jsonb) from public,anon,authenticated;
grant execute on function public.paui114_reserve_confirmed_reply(jsonb) to service_role;
commit;
