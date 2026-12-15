-- Candidate only. Date history is attached to a specific immutable invoice,
-- and does not create a receivable or change the selected payment basis.
begin;
create table public.paui134_invoice_date_events (
 id uuid primary key default gen_random_uuid(),
 inquiry_id uuid not null,
 invoice_id uuid not null,
 revision bigint not null check(revision > 0),
 operation_id uuid not null unique,
 due_date date,
 customer_planned_payment_on date,
 reason text not null check(char_length(btrim(reason)) between 1 and 2000),
 evidence text not null check(char_length(btrim(evidence)) between 1 and 2000),
 created_at timestamptz not null default now(),
 created_by uuid not null references auth.users(id),
 foreign key(invoice_id,inquiry_id) references public.paui133_invoice_revisions(id,inquiry_id) on delete restrict,
 unique(invoice_id,revision)
);
create trigger paui134_invoice_dates_immutable before update or delete on public.paui134_invoice_date_events
 for each row execute function public.pa_v5_immutable_history();
alter table public.paui134_invoice_date_events enable row level security;
revoke all on public.paui134_invoice_date_events from public,anon,authenticated;
grant select on public.paui134_invoice_date_events to service_role;

create function public.paui134_change_invoice_dates(p_actor uuid,p_case uuid,p_invoice uuid,
 p_expected_revision bigint,p_operation uuid,p_due_date date,p_planned_date date,p_reason text,p_evidence text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_prior public.paui134_invoice_date_events%rowtype;v_revision bigint;
begin
 perform public.pa_v5_assert_admin(p_actor);
 if p_operation is null or p_expected_revision is null or p_expected_revision<0
   or char_length(btrim(coalesce(p_reason,''))) not between 1 and 2000
   or char_length(btrim(coalesce(p_evidence,''))) not between 1 and 2000 then raise exception 'invalid_billing'; end if;
 perform 1 from public.pa_inquiries where id=p_case and deleted_at is null for update;
 if not found then raise exception 'case_unavailable'; end if;
 perform 1 from public.paui133_invoice_revisions where id=p_invoice and inquiry_id=p_case;
 if not found then raise exception 'invalid_billing'; end if;
 select * into v_prior from public.paui134_invoice_date_events where operation_id=p_operation;
 if found then
  if v_prior.inquiry_id is distinct from p_case or v_prior.invoice_id is distinct from p_invoice
   or v_prior.revision is distinct from p_expected_revision+1 or v_prior.created_by is distinct from p_actor
   or v_prior.due_date is distinct from p_due_date or v_prior.customer_planned_payment_on is distinct from p_planned_date
   or v_prior.reason is distinct from btrim(p_reason) or v_prior.evidence is distinct from btrim(p_evidence)
  then raise exception 'idempotency_payload_mismatch'; end if;
  return jsonb_build_object('revision',v_prior.revision,'already_committed',true);
 end if;
 select coalesce(max(revision),0) into v_revision from public.paui134_invoice_date_events where invoice_id=p_invoice;
 if v_revision<>p_expected_revision then raise exception 'billing_revision_changed'; end if;
 insert into public.paui134_invoice_date_events(inquiry_id,invoice_id,revision,operation_id,due_date,customer_planned_payment_on,reason,evidence,created_by)
 values(p_case,p_invoice,v_revision+1,p_operation,p_due_date,p_planned_date,btrim(p_reason),btrim(p_evidence),p_actor);
 return jsonb_build_object('revision',v_revision+1,'already_committed',false);
end $$;
revoke all on function public.paui134_change_invoice_dates(uuid,uuid,uuid,bigint,uuid,date,date,text,text) from public,anon,authenticated;
grant execute on function public.paui134_change_invoice_dates(uuid,uuid,uuid,bigint,uuid,date,date,text,text) to service_role;
commit;
