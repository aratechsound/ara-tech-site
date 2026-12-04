begin;

create unique index pa_billing_payment_dates_operation_idx
  on public.pa_inquiry_audit ((details->>'operation_id'))
  where action = 'billing_payment_dates_updated';

create function public.paui114_change_billing_payment_dates(
  p_actor uuid, p_case uuid, p_billing uuid, p_expected_revision bigint, p_operation uuid,
  p_due date, p_planned date, p_reason text, p_evidence text
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  inquiry public.pa_inquiries%rowtype;
  billing public.pa_billings%rowtype;
  existing public.pa_inquiry_audit%rowtype;
  commercial public.pa_case_commercial_state%rowtype;
  requested jsonb;
  result jsonb;
begin
  perform public.pa_v5_assert_admin(p_actor);
  if p_operation is null or char_length(btrim(coalesce(p_reason,''))) not between 1 and 2000
    or char_length(btrim(coalesce(p_evidence,''))) not between 1 and 2000 then
    raise exception 'due_date_evidence_required';
  end if;

  select * into inquiry from public.pa_inquiries where id=p_case and deleted_at is null for update;
  if not found then raise exception 'case_unavailable'; end if;

  requested := jsonb_build_object('billing_id',p_billing,'due_date',p_due,'planned_date',p_planned,
    'reason',btrim(p_reason),'evidence',btrim(p_evidence));
  select * into existing from public.pa_inquiry_audit
    where action='billing_payment_dates_updated' and details->>'operation_id'=p_operation::text;
  if found then
    if existing.inquiry_id<>p_case or existing.actor_user_id is distinct from p_actor
      or existing.details->'requested' is distinct from requested then
      raise exception 'idempotency_payload_mismatch';
    end if;
    return existing.details->'result' || jsonb_build_object('already_committed',true);
  end if;

  if inquiry.status in ('closed','cancelled','declined','schedule_unavailable','on_hold')
    or exists(select 1 from public.pa_case_progress where inquiry_id=p_case and (is_on_hold or closed_at is not null)) then
    raise exception 'case_unavailable';
  end if;
  select * into commercial from public.pa_case_commercial_state where inquiry_id=p_case for update;
  if not found or commercial.revision is distinct from p_expected_revision then raise exception 'billing_revision_changed'; end if;
  select * into billing from public.pa_billings where id=p_billing and inquiry_id=p_case and state='open' for update;
  if not found then raise exception 'billing_not_open'; end if;

  update public.pa_billings set due_date=p_due, customer_planned_payment_on=p_planned,
    due_basis=jsonb_build_object('status',case when p_due is null then 'unconfirmed' else 'agreed' end,
      'source','owner_payment_date_update','evidence',btrim(p_evidence)), updated_at=now()
    where id=p_billing;
  update public.pa_case_progress set payment_due_on=p_due,updated_at=now(),updated_by=p_actor where inquiry_id=p_case;
  update public.pa_case_commercial_state set revision=revision+1,updated_at=now(),updated_by=p_actor where inquiry_id=p_case;

  result := jsonb_build_object('id',p_billing,'due_date',p_due,'customer_planned_payment_on',p_planned,
    'revision',commercial.revision+1,'already_committed',false);
  insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details)
    values(p_case,p_actor,'billing_payment_dates_updated',jsonb_build_object(
      'operation_id',p_operation, 'requested',requested,'result',result,
      'previous',jsonb_build_object('due_date',billing.due_date,'due_basis',billing.due_basis,
        'planned_date',billing.customer_planned_payment_on)));
  return result;
end;
$$;

revoke all on function public.paui114_change_billing_payment_dates(uuid,uuid,uuid,bigint,uuid,date,date,text,text)
  from public,anon,authenticated;
grant execute on function public.paui114_change_billing_payment_dates(uuid,uuid,uuid,bigint,uuid,date,date,text,text)
  to service_role;

commit;
