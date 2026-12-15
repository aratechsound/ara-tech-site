begin;

alter table public.pa_mail_send_attempts add column confirmation_fingerprint text
  check (confirmation_fingerprint ~ '^[a-f0-9]{64}$');

create function public.paui114_reserve_confirmed_reply(p_attempt jsonb)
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
  if candidate.outbox_id is not null or candidate.operation_key is null
    or (candidate.confirmation_fingerprint is not null and candidate.operation_key is distinct from candidate.lookup_key)
    or candidate.inquiry_id is null or candidate.actor_id is null
    or candidate.reply_audit_details is null then
    return 'conflict';
  end if;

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
      on r.operation_key = a.operation_key and r.state = 'sent' and r.gmail_thread_id = a.thread_id
    where a.inquiry_id = candidate.inquiry_id and a.outbox_id is null and r.operation_key is null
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
  return 'created';
end;
$$;

revoke all on function public.paui114_reserve_confirmed_reply(jsonb) from public, anon, authenticated;
grant execute on function public.paui114_reserve_confirmed_reply(jsonb) to service_role;

commit;
