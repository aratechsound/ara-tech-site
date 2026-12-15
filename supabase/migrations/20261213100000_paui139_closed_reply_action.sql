-- PAUI-139: customer follow-up is independent of read and business closure.
begin;
create table public.paui139_closed_reply_events (
  inquiry_id uuid not null references public.pa_inquiries(id) on delete restrict,
  gmail_message_id text not null check (gmail_message_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  gmail_thread_id text not null check (gmail_thread_id ~ '^[A-Za-z0-9_-]{1,200}$'),
  from_address text not null,
  received_at timestamptz not null,
  verified boolean not null,
  primary key (inquiry_id, gmail_message_id)
);
create table public.paui139_closed_reply_action (
  inquiry_id uuid primary key references public.pa_inquiries(id) on delete restrict,
  pending boolean not null default false,
  unverified boolean not null default false,
  reply_source_id text,
  dispatch_operation text check (dispatch_operation is null or dispatch_operation ~ '^[a-f0-9]{64}$'),
  revision bigint not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.paui139_closed_reply_events enable row level security;
alter table public.paui139_closed_reply_action enable row level security;
create policy paui139_admin_read on public.paui139_closed_reply_action for select to authenticated using (public.is_work_admin());
revoke all on public.paui139_closed_reply_events, public.paui139_closed_reply_action from public, anon, authenticated;
grant select on public.paui139_closed_reply_action to authenticated;

create function public.paui139_record_closed_reply(p_actor uuid, p_case uuid, p_message text, p_received timestamptz, p_verified boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_case public.pa_inquiries%rowtype; v_closed timestamptz; v_new boolean; v_thread text; v_from text;
begin
  perform public.pa_v5_assert_admin(p_actor);
  select * into v_case from public.pa_inquiries where id=p_case and deleted_at is null for update;
  if not found or v_case.status <> 'closed' or to_jsonb(v_case)->>'recontact_closed_at' is not null then raise exception 'closed_reply_unavailable'; end if;
  select closed_at into v_closed from public.pa_case_progress where inquiry_id=p_case;
  -- Gmail timestamps have millisecond precision; retain the narrow boundary as
  -- unverified so truncation cannot silently hide a reply at closure time.
  if v_closed is null or p_received is null or p_verified is null or p_received < v_closed-interval '1 second' or p_received > now()+interval '5 minutes'
     or (p_received < v_closed and p_verified) then raise exception 'closed_reply_invalid_time'; end if;
  select gmail_thread_id,from_address into v_thread,v_from from public.pa_gmail_message_index
    where inquiry_id=p_case and gmail_message_id=p_message and direction='inbound';
  if p_message is null or p_message !~ '^[A-Za-z0-9_-]{1,200}$' or v_thread is null or v_from is null then raise exception 'closed_reply_message_mismatch'; end if;
  insert into public.paui139_closed_reply_events(inquiry_id,gmail_message_id,gmail_thread_id,from_address,received_at,verified) values(p_case,p_message,v_thread,v_from,p_received,p_verified)
    on conflict do nothing;
  v_new := found;
  if v_new then
    insert into public.paui139_closed_reply_action(inquiry_id,pending,unverified,reply_source_id,revision,updated_at) values(p_case,true,not p_verified,case when p_verified then p_message else null end,1,now())
      on conflict(inquiry_id) do update set pending=true,
        unverified=(case when public.paui139_closed_reply_action.pending then public.paui139_closed_reply_action.unverified or not p_verified else not p_verified end),
        reply_source_id=(case when p_verified then p_message when public.paui139_closed_reply_action.pending then public.paui139_closed_reply_action.reply_source_id else null end),
        revision=public.paui139_closed_reply_action.revision+1,updated_at=now();
  end if;
  return jsonb_build_object('new',v_new);
end $$;

create function public.paui139_resolve_closed_reply(p_actor uuid, p_case uuid, p_revision bigint)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result public.paui139_closed_reply_action%rowtype;
begin
  perform public.pa_v5_assert_admin(p_actor);
  perform 1 from public.pa_inquiries where id=p_case and status='closed' and deleted_at is null for update;
  if not found then raise exception 'closed_reply_unavailable'; end if;
  update public.paui139_closed_reply_action set pending=false,reply_source_id=null,revision=revision+1,updated_at=now()
    where inquiry_id=p_case and pending and revision=p_revision and dispatch_operation is null returning * into v_result;
  if not found then raise exception 'closed_reply_changed'; end if;
  insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details)
    values(p_case,p_actor,'paui139_customer_followup_resolved',jsonb_build_object('revision',p_revision));
  return jsonb_build_object('inquiry_id',p_case,'pending',false,'revision',v_result.revision);
end $$;
-- Serialize an explicit no-longer-needed decision with the start of a send.
-- A lost result keeps the reservation until the normal reconciliation path
-- has established a provider receipt; it is never retried automatically.
create function public.paui139_claim_closed_reply_send(p_actor uuid,p_case uuid,p_message text,p_operation text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_action public.paui139_closed_reply_action%rowtype;
begin
  perform public.pa_v5_assert_admin(p_actor);
  if p_operation is null or p_operation !~ '^[a-f0-9]{64}$' then raise exception 'invalid_mail_attempt'; end if;
  perform 1 from public.pa_inquiries where id=p_case and status='closed' and deleted_at is null for update;
  if not found then raise exception 'reply_case_closed'; end if;
  perform public.paui139_authorize_closed_reply(p_actor,p_case,p_message);
  update public.paui139_closed_reply_action set dispatch_operation=p_operation,updated_at=now()
    where inquiry_id=p_case and pending and reply_source_id=p_message and dispatch_operation is null returning * into v_action;
  if not found then raise exception 'closed_reply_changed'; end if;
  return jsonb_build_object('claimed',true);
end $$;
create function public.paui139_finish_closed_reply_send(p_actor uuid,p_case uuid,p_operation text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  perform public.pa_v5_assert_admin(p_actor);
  perform 1 from public.pa_inquiries where id=p_case for update;
  if not exists(select 1 from public.pa_mail_send_attempts a join public.pa_mail_send_results r on r.operation_key=a.operation_key
    where a.inquiry_id=p_case and a.actor_id=p_actor and a.operation_key=p_operation and r.state='sent') then raise exception 'mail_outcome_unknown'; end if;
  update public.paui139_closed_reply_action set dispatch_operation=null,updated_at=now()
    where inquiry_id=p_case and dispatch_operation=p_operation;
  if not found then raise exception 'closed_reply_changed'; end if;
  return jsonb_build_object('released',true);
end $$;
-- The existing send-once reservation and follow-up lock commit together.
-- If the follow-up was resolved first, no phantom send attempt is created.
create function public.paui139_reserve_closed_reply(p_actor uuid,p_case uuid,p_message text,p_attempt jsonb)
returns text language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_decision text; v_operation text;
begin
  perform public.pa_v5_assert_admin(p_actor);
  if p_attempt->>'actor_id' is distinct from p_actor::text or p_attempt->>'inquiry_id' is distinct from p_case::text then raise exception 'invalid_mail_attempt'; end if;
  v_operation=p_attempt->>'operation_key';
  perform 1 from public.pa_inquiries where id=p_case and status='closed' and deleted_at is null for update;
  if not found then raise exception 'reply_case_closed'; end if;
  perform public.paui139_authorize_closed_reply(p_actor,p_case,p_message);
  v_decision=public.paui114_reserve_confirmed_reply(p_attempt);
  if v_decision='created' then perform public.paui139_claim_closed_reply_send(p_actor,p_case,p_message,v_operation); end if;
  return v_decision;
end $$;
create function public.paui139_authorize_closed_reply(p_actor uuid,p_case uuid,p_message text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_from text;
begin
  perform public.pa_v5_assert_admin(p_actor);
  select m.from_address into v_from from public.pa_inquiries i
    join public.paui139_closed_reply_action a on a.inquiry_id=i.id and a.pending and a.reply_source_id=p_message
    join public.paui139_closed_reply_events e on e.inquiry_id=i.id and e.gmail_message_id=p_message and e.verified
    join public.pa_gmail_message_index m on m.inquiry_id=i.id and m.gmail_message_id=e.gmail_message_id and m.gmail_thread_id=e.gmail_thread_id and m.from_address=e.from_address and m.direction='inbound'
    where i.id=p_case and i.status='closed' and i.deleted_at is null and to_jsonb(i)->>'recontact_closed_at' is null;
  if v_from is null then raise exception 'closed_reply_not_authorized'; end if;
  return jsonb_build_object('inquiry_id',p_case,'message_id',p_message,'from_address',v_from);
end $$;
revoke all on function public.paui139_record_closed_reply(uuid,uuid,text,timestamptz,boolean), public.paui139_resolve_closed_reply(uuid,uuid,bigint), public.paui139_authorize_closed_reply(uuid,uuid,text), public.paui139_claim_closed_reply_send(uuid,uuid,text,text), public.paui139_finish_closed_reply_send(uuid,uuid,text), public.paui139_reserve_closed_reply(uuid,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.paui139_record_closed_reply(uuid,uuid,text,timestamptz,boolean), public.paui139_resolve_closed_reply(uuid,uuid,bigint), public.paui139_authorize_closed_reply(uuid,uuid,text), public.paui139_finish_closed_reply_send(uuid,uuid,text), public.paui139_reserve_closed_reply(uuid,uuid,text,jsonb) to service_role;
commit;
