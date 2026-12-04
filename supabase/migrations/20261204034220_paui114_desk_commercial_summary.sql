begin;

-- The Desk and its action panel use this same case-level readback.  No
-- documents, mail content, token hashes or contact details are projected.
create view public.paui114_desk_commercial_summary with (security_invoker=true) as
select
  i.id as inquiry_id,
  i.status as case_status,
  coalesce(s.revision,0) as revision,
  s.current_estimate_revision_id,
  estimate.revision_number as current_estimate_version,
  accepted.id as accepted_contract_id,
  accepted.version as accepted_offer_version,
  accepted.estimate_revision_id as accepted_estimate_revision_id,
  agreed_estimate.revision_number as accepted_estimate_version,
  active.id as active_offer_id,
  active.version as active_offer_version,
  active.estimate_revision_id as active_estimate_revision_id,
  active.expires_at as active_offer_expires_at,
  delivery.state as confirmation_delivery_state,
  case when exists (
    select 1 from public.pa_contract_offers o
    left join public.pa_contract_tokens t on t.offer_id=o.id
    left join public.pa_contracts c on c.id=o.id and c.inquiry_id=i.id
    where o.inquiry_id=i.id and c.id is null and (t.offer_id is null or t.state='accepted')
  ) then 'incomplete' else 'complete' end as confirmation_readback,
  billing.id as billing_id,
  billing.billing_number,
  billing.state as billing_state,
  billing.currency,
  billing.amount_minor,
  billing.due_date,
  billing.customer_planned_payment_on,
  case when billing.id is not null then paid.amount+corrections.amount end as paid_minor,
  case when billing.id is not null then billing.amount_minor-paid.amount-corrections.amount end as balance_minor
from public.pa_inquiries i
left join public.pa_case_commercial_state s on s.inquiry_id=i.id
left join public.pa_estimate_revisions estimate
  on estimate.inquiry_id=i.id and estimate.id=s.current_estimate_revision_id
left join lateral (
  select c.id,c.version,o.estimate_revision_id
  from public.pa_contracts c
  join public.pa_contract_offers o on o.id=c.id and o.inquiry_id=c.inquiry_id
  where c.inquiry_id=i.id
  order by c.version desc
  limit 1
) accepted on true
left join public.pa_estimate_revisions agreed_estimate
  on agreed_estimate.inquiry_id=i.id and agreed_estimate.id=accepted.estimate_revision_id
left join lateral (
  select o.id,o.version,o.estimate_revision_id,o.expires_at
  from public.pa_contract_offers o
  join public.pa_contract_tokens t on t.offer_id=o.id and t.state='active'
  where o.inquiry_id=i.id
  order by o.version desc
  limit 1
) active on true
left join lateral (
  select coalesce(to_jsonb(j)->>'delivery_state',j.state) as state
  from public.pa_commercial_outbox j
  where j.inquiry_id=i.id and j.job_kind='confirmation' and j.aggregate_id=coalesce(accepted.id,active.id)
  order by coalesce(j.finished_at,j.created_at) desc,j.id desc
  limit 1
) delivery on true
left join lateral (
  select b.id,b.billing_number,b.state,b.currency,b.amount_minor,b.due_date,b.customer_planned_payment_on
  from public.pa_billings b
  where b.inquiry_id=i.id
  order by (b.state='open') desc,b.billing_number desc
  limit 1
) billing on true
left join lateral (
  select coalesce(sum(round(p.amount)::bigint),0) as amount
  from public.pa_payment_records p
  where p.inquiry_id=i.id and p.billing_id=billing.id
) paid on billing.id is not null
left join lateral (
  select coalesce(sum(a.delta_minor),0) as amount
  from public.pa_payment_adjustments a
  where a.inquiry_id=i.id and (
    a.billing_id=billing.id or (a.billing_id is null and exists (
      select 1 from public.pa_payment_records p
      where p.id=a.payment_id and p.inquiry_id=i.id and p.billing_id=billing.id
    ))
  )
) corrections on billing.id is not null
where i.case_type='PA_EVENT' and i.deleted_at is null;

grant select (id,status,case_type,deleted_at) on public.pa_inquiries to service_role;
grant select (id,inquiry_id,billing_id,amount) on public.pa_payment_records to service_role;
revoke all on public.paui114_desk_commercial_summary from public,anon,authenticated,service_role;
grant select on public.paui114_desk_commercial_summary to service_role;

commit;
