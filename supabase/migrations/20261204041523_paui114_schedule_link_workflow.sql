begin;

create function public.paui114_manage_schedule_link(
  p_case uuid,p_expected_revision integer,p_expected_token uuid,p_action text,
  p_public_fields jsonb,p_token text,p_expires_at timestamptz
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_case public.pa_inquiries%rowtype;
  v_saved public.pa_schedule_tokens%rowtype;
  v_issued record;
  v_status text;
begin
  if not public.is_work_admin() then raise exception 'not_authorized' using errcode='42501'; end if;
  select * into v_case from public.pa_inquiries
    where id=p_case and case_type='PA_EVENT' and deleted_at is null for update;
  if not found or v_case.schedule_state='completed'
    or v_case.status in ('closed','declined','cancelled','schedule_confirmed','schedule_unavailable','on_hold')
    or exists(select 1 from public.pa_case_progress p where p.inquiry_id=p_case and (p.is_on_hold or p.closed_at is not null))
    or exists(select 1 from public.pa_contracts c where c.inquiry_id=p_case) then
    raise exception 'schedule_link_not_allowed';
  end if;
  select * into v_saved from public.pa_schedule_tokens t where t.inquiry_id=p_case
    order by t.issued_at desc,t.id desc limit 1 for update;
  if v_case.revision is distinct from p_expected_revision or v_saved.id is distinct from p_expected_token then
    raise exception 'schedule_link_changed';
  end if;
  if p_action='revoke' then
    if v_saved.id is null or v_saved.revoked_at is not null or v_saved.answered_at is not null
      or not public.revoke_pa_schedule_token(p_case) then raise exception 'schedule_link_not_allowed'; end if;
    select c.revision,c.status into v_case.revision,v_status from public.pa_inquiries c where c.id=p_case;
    return jsonb_build_object('case_id',p_case,'case_revision',v_case.revision,'case_status',v_status,
      'token_id',v_saved.id,'state','revoked');
  end if;
  if p_action is distinct from 'issue' or jsonb_typeof(p_public_fields) is distinct from 'object'
    or char_length(btrim(coalesce(p_public_fields->>'event_name',''))) not between 1 and 240
    or char_length(btrim(coalesce(p_public_fields->>'venue',''))) not between 1 and 300
    or char_length(btrim(coalesce(p_public_fields->>'conditions',''))) not between 1 and 10000
    or p_public_fields->>'event_date' is null or p_expires_at is null then
    raise exception 'invalid_public_schedule';
  end if;
  v_status:=case when v_case.status in ('second_form_not_issued','second_form_issued','schedule_unconfirmed',
    'customer_responded','schedule_adjusting','needs_confirmation') then v_case.status else 'schedule_coordination' end;
  update public.pa_inquiries set status=v_status,
    public_event_name=btrim(p_public_fields->>'event_name'),
    public_event_date=(p_public_fields->>'event_date')::date,
    public_event_time=nullif(btrim(p_public_fields->>'event_time'),''),
    public_venue=btrim(p_public_fields->>'venue'),
    public_conditions=btrim(p_public_fields->>'conditions')
    where id=p_case;
  select * into v_issued from public.issue_pa_schedule_token(p_case,p_token,p_expires_at);
  select c.revision,c.status into v_case.revision,v_status from public.pa_inquiries c where c.id=p_case;
  return jsonb_build_object('case_id',p_case,'case_revision',v_case.revision,'case_status',v_status,
    'token_id',v_issued.token_id,'issued_at',v_issued.issued_at,'expires_at',v_issued.expires_at,'state','issued');
end $$;

revoke all on function public.paui114_manage_schedule_link(uuid,integer,uuid,text,jsonb,text,timestamptz)
  from public,anon,authenticated;
grant execute on function public.paui114_manage_schedule_link(uuid,integer,uuid,text,jsonb,text,timestamptz)
  to authenticated;

commit;
