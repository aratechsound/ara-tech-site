begin;

alter table public.pa_mail_send_attempts
  add column reply_audit_details jsonb
  check (jsonb_typeof(reply_audit_details) = 'object'
    and octet_length(reply_audit_details::text) <= 32768);

create unique index pa_inquiry_audit_reply_operation_idx
  on public.pa_inquiry_audit ((details->>'mail_operation_key'))
  where action = 'gmail_case_reply_sent' and details ? 'mail_operation_key';

grant insert (inquiry_id, actor_user_id, action, details)
  on public.pa_inquiry_audit to service_role;
grant select (action, details)
  on public.pa_inquiry_audit to service_role;

create function public.paui114_record_reply_audit(p_operation_key text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  accepted record;
begin
  select a.inquiry_id, a.actor_id, a.reply_audit_details, r.gmail_message_id, r.gmail_thread_id
    into accepted
    from public.pa_mail_send_attempts as a
    join public.pa_mail_send_results as r using (operation_key)
    where a.operation_key = p_operation_key
      and a.reply_audit_details is not null
      and r.state = 'sent'
      and r.gmail_thread_id = a.thread_id;
  if not found then
    return false;
  end if;

  insert into public.pa_inquiry_audit (inquiry_id, actor_user_id, action, details)
    values (accepted.inquiry_id, accepted.actor_id, 'gmail_case_reply_sent',
      accepted.reply_audit_details || jsonb_build_object(
        'mail_operation_key', p_operation_key,
        'gmail_message_id', accepted.gmail_message_id,
        'gmail_thread_id', accepted.gmail_thread_id
      ))
    on conflict ((details->>'mail_operation_key'))
    where action = 'gmail_case_reply_sent' and details ? 'mail_operation_key'
    do nothing;
  return true;
end;
$$;

revoke all on function public.paui114_record_reply_audit(text) from public, anon, authenticated;
grant execute on function public.paui114_record_reply_audit(text) to service_role;

commit;
