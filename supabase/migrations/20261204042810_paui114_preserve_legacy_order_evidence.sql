begin;

create function public.paui114_preserve_legacy_order_evidence()
returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
  if old.formal_contract_id is not null or new.formal_contract_id is null
    or (old.estimate_approved_on is null and old.booking_confirmed_on is null) then return new; end if;
  if not exists(select 1 from public.pa_contracts c where c.id=new.formal_contract_id and c.inquiry_id=new.inquiry_id)
    then return new; end if;

  insert into public.pa_inquiry_audit(inquiry_id,action,details)
    values(new.inquiry_id,'legacy_order_evidence_preserved',jsonb_build_object(
      'accepted_contract_id',new.formal_contract_id,'previous_estimate_approved_on',old.estimate_approved_on,
      'previous_booking_confirmed_on',old.booking_confirmed_on,'previous_confirmed_event_date',old.confirmed_event_date,
      'previous_estimate_amount',old.estimate_amount
    ));
  new.estimate_approved_on:=coalesce(old.estimate_approved_on,new.estimate_approved_on);
  new.booking_confirmed_on:=coalesce(old.booking_confirmed_on,new.booking_confirmed_on);
  return new;
end $$;

revoke all on function public.paui114_preserve_legacy_order_evidence() from public,anon,authenticated,service_role;
create trigger paui114_preserve_legacy_order_evidence
  before update of formal_contract_id on public.pa_case_progress
  for each row execute function public.paui114_preserve_legacy_order_evidence();

commit;
