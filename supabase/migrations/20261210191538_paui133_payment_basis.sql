-- Candidate only. Payment confirmation is an attestation, not a bank ledger.
begin;
create table public.paui133_payment_basis (
 inquiry_id uuid primary key references public.pa_inquiries(id) on delete restrict,
 revision bigint not null check(revision>0),
 document_id uuid not null, source_kind text not null check(source_kind in ('estimate','invoice')),
 source_id uuid not null, amount_minor bigint not null check(amount_minor>0),
 status text not null check(status in ('unconfirmed','confirmed','review')),
 confirmation_event_id uuid, updated_at timestamptz not null default now(), updated_by uuid not null references auth.users(id),
 foreign key(document_id,inquiry_id) references public.pa_commercial_documents(id,inquiry_id) on delete restrict
);
create table public.paui133_payment_basis_events (
 id uuid primary key, inquiry_id uuid not null references public.pa_inquiries(id) on delete restrict,
 operation_id uuid not null unique, revision bigint not null check(revision>0),
 event_kind text not null check(event_kind in ('basis_selected','confirmed','confirmation_cancelled','legacy_evidence_changed')),
 document_id uuid not null, source_kind text not null,source_id uuid not null,amount_minor bigint not null,
 method text check(method in ('cash','bank_transfer')),payment_date date,reason text,
 evidence jsonb not null default '{}'::jsonb check(jsonb_typeof(evidence)='object'),
 created_at timestamptz not null default now(),created_by uuid not null references auth.users(id),
 foreign key(document_id,inquiry_id) references public.pa_commercial_documents(id,inquiry_id) on delete restrict,
 unique(id,inquiry_id),unique(inquiry_id,revision)
);
-- Invoices may be registered before a contract exists. These versions refer
-- to immutable document bytes and do not represent a second receivable.
create table public.paui133_invoice_revisions (
 id uuid primary key,inquiry_id uuid not null references public.pa_inquiries(id) on delete restrict,
 revision_number integer not null check(revision_number>0),document_id uuid not null,amount_minor bigint not null check(amount_minor>0),
 operation_id uuid not null unique,created_at timestamptz not null default now(),created_by uuid not null references auth.users(id),
 foreign key(document_id,inquiry_id) references public.pa_commercial_documents(id,inquiry_id) on delete restrict,
 unique(id,inquiry_id),unique(inquiry_id,revision_number)
);
create trigger paui133_invoice_revisions_immutable before update or delete on public.paui133_invoice_revisions
 for each row execute function public.pa_v5_immutable_history();
alter table public.paui133_invoice_revisions enable row level security;
revoke all on public.paui133_invoice_revisions from public,anon,authenticated;
grant select on public.paui133_invoice_revisions to service_role;
alter table public.paui133_payment_basis add constraint paui133_basis_event_fk foreign key(confirmation_event_id,inquiry_id)
 references public.paui133_payment_basis_events(id,inquiry_id) on delete restrict;
create trigger paui133_payment_basis_events_immutable before update or delete on public.paui133_payment_basis_events
 for each row execute function public.pa_v5_immutable_history();
alter table public.paui133_payment_basis enable row level security;
alter table public.paui133_payment_basis_events enable row level security;
revoke all on public.paui133_payment_basis,public.paui133_payment_basis_events from public,anon,authenticated;
grant select on public.paui133_payment_basis,public.paui133_payment_basis_events to service_role;
-- Distinguish an unset basis from cases that already contain payment evidence.
create view public.paui133_legacy_payment_cases with (security_invoker=true) as
 select inquiry_id from public.pa_payment_records union select inquiry_id from public.pa_payment_adjustments
 union select inquiry_id from public.pa_case_commercial_state where settlement_state='difference_review' or unresolved_changes;
revoke all on public.paui133_legacy_payment_cases from public,anon,authenticated;
grant select on public.paui133_legacy_payment_cases to service_role;
create view public.paui133_payment_basis_list with (security_invoker=true) as
 select b.inquiry_id,b.revision,
  case when coalesce(s.unresolved_changes,false) or (s.settlement_state='difference_review' and not coalesce((
    b.status='confirmed' and coalesce(e.evidence->>'legacy_settlement_reviewed','false')='true'
    and e.evidence->>'legacy_state_revision'=s.revision::text and nullif(btrim(e.reason),'') is not null
  ),false)) then 'review' else b.status end as status
 from public.paui133_payment_basis b
 left join public.pa_case_commercial_state s on s.inquiry_id=b.inquiry_id
 left join public.paui133_payment_basis_events e on e.id=b.confirmation_event_id and e.inquiry_id=b.inquiry_id;
revoke all on public.paui133_payment_basis_list from public,anon,authenticated;
grant select on public.paui133_payment_basis_list to service_role;

-- Legacy payment RPCs remain available. Any new evidence invalidates an
-- earlier attestation and its revision; it must never silently close a case.
create function public.paui133_legacy_evidence_changed() returns trigger
language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_basis public.paui133_payment_basis%rowtype;v_actor uuid;
begin
 perform 1 from public.pa_inquiries where id=new.inquiry_id and deleted_at is null for update;
 if not found then raise exception 'case_unavailable'; end if;
 select * into v_basis from public.paui133_payment_basis where inquiry_id=new.inquiry_id for update;
 if not found then return new; end if;
 if tg_table_name='pa_payment_records' then v_actor:=new.confirmed_by; else v_actor:=new.adjusted_by; end if;
 v_actor:=coalesce(v_actor,v_basis.updated_by);
 insert into public.paui133_payment_basis_events(id,inquiry_id,operation_id,revision,event_kind,document_id,source_kind,source_id,amount_minor,evidence,created_by)
 values(gen_random_uuid(),new.inquiry_id,gen_random_uuid(),v_basis.revision+1,'legacy_evidence_changed',v_basis.document_id,v_basis.source_kind,v_basis.source_id,v_basis.amount_minor,
  jsonb_build_object('previous_revision',v_basis.revision,'previous_status',v_basis.status,'source_table',tg_table_name,'source_id',new.id),v_actor);
 update public.paui133_payment_basis set revision=revision+1,status='review',confirmation_event_id=null,updated_at=now(),updated_by=v_actor where inquiry_id=new.inquiry_id;
 return new;
end $$;
revoke all on function public.paui133_legacy_evidence_changed() from public,anon,authenticated;
create trigger paui133_payment_record_review after insert on public.pa_payment_records for each row execute function public.paui133_legacy_evidence_changed();
create trigger paui133_payment_adjustment_review after insert on public.pa_payment_adjustments for each row execute function public.paui133_legacy_evidence_changed();

create function public.paui133_select_payment_basis(p_actor uuid,p_case uuid,p_expected_revision bigint,p_operation uuid,
 p_source_kind text,p_source_id uuid,p_expected_document uuid,p_expected_amount bigint,p_carry_confirmation boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_basis public.paui133_payment_basis%rowtype;v_prior public.paui133_payment_basis_events%rowtype;v_legacy public.pa_case_commercial_state%rowtype;
 v_doc uuid;v_amount bigint;v_event uuid:=gen_random_uuid();v_next bigint;v_status text;v_confirmation uuid;
begin
 perform public.pa_v5_assert_admin(p_actor);
 if p_operation is null or p_expected_revision is null or p_expected_revision<0 or p_carry_confirmation is null
  or p_source_kind not in ('estimate','invoice') then raise exception 'invalid_payment_basis'; end if;
 perform 1 from public.pa_inquiries where id=p_case and deleted_at is null for update;
 if not found then raise exception 'case_unavailable'; end if;
 select * into v_prior from public.paui133_payment_basis_events where operation_id=p_operation;
 if found then
  if v_prior.inquiry_id is distinct from p_case or v_prior.event_kind<>'basis_selected' or v_prior.source_kind is distinct from p_source_kind
   or v_prior.source_id is distinct from p_source_id or v_prior.document_id is distinct from p_expected_document
   or v_prior.amount_minor is distinct from p_expected_amount or v_prior.created_by is distinct from p_actor
   or v_prior.evidence->>'previous_revision' is distinct from p_expected_revision::text
   or v_prior.evidence->>'carry_confirmation' is distinct from p_carry_confirmation::text
  then raise exception 'idempotency_payload_mismatch'; end if;
  return jsonb_build_object('revision',v_prior.revision,'already_committed',true);
 end if;
 select * into v_basis from public.paui133_payment_basis where inquiry_id=p_case for update;
 if coalesce(v_basis.revision,0)<>p_expected_revision then raise exception 'payment_basis_changed'; end if;
 if p_source_kind='estimate' then
  select e.document_id,e.amount_minor into v_doc,v_amount from public.pa_estimate_revisions e
   join public.pa_case_commercial_state s on s.inquiry_id=e.inquiry_id and s.current_estimate_revision_id=e.id
   where e.id=p_source_id and e.inquiry_id=p_case and e.series='pre_contract' and e.lifecycle='issued';
 else
  select candidates.document_id,candidates.amount_minor into v_doc,v_amount from (
   select b.invoice_document_id document_id,b.amount_minor from public.pa_billings b
    where b.id=p_source_id and b.inquiry_id=p_case and b.invoice_policy='separate_pdf' and b.state<>'void'
   union all select r.document_id,r.amount_minor from public.paui133_invoice_revisions r where r.id=p_source_id and r.inquiry_id=p_case
  ) candidates;
 end if;
 if v_doc is null or v_doc is distinct from p_expected_document or v_amount is distinct from p_expected_amount or v_amount<=0
  or not exists(select 1 from public.pa_commercial_documents d where d.id=v_doc and d.inquiry_id=p_case
    and d.mime_type='application/pdf' and d.sha256=encode(sha256(d.content),'hex')) then raise exception 'document_identity_mismatch'; end if;
 if p_carry_confirmation and (v_basis.status is distinct from 'confirmed' or v_basis.amount_minor is distinct from v_amount or v_basis.confirmation_event_id is null)
 then raise exception 'confirmation_carry_not_allowed'; end if;
 v_confirmation:=case when p_carry_confirmation then v_basis.confirmation_event_id else null end;
 v_legacy:=public.pa_v5_state(p_case);
 v_status:=case when p_carry_confirmation then 'confirmed'
  when v_basis.status in ('confirmed','review') or v_legacy.settlement_state='difference_review' or exists(select 1 from public.pa_payment_records where inquiry_id=p_case) then 'review'
  else 'unconfirmed' end;
 v_next:=p_expected_revision+1;
 insert into public.paui133_payment_basis_events(id,inquiry_id,operation_id,revision,event_kind,document_id,source_kind,source_id,amount_minor,evidence,created_by)
 values(v_event,p_case,p_operation,v_next,'basis_selected',v_doc,p_source_kind,p_source_id,v_amount,
  jsonb_build_object('previous_revision',p_expected_revision,'carry_confirmation',p_carry_confirmation,'result_status',v_status,'previous_confirmation_id',v_basis.confirmation_event_id),p_actor);
 insert into public.paui133_payment_basis(inquiry_id,revision,document_id,source_kind,source_id,amount_minor,status,confirmation_event_id,updated_by)
 values(p_case,v_next,v_doc,p_source_kind,p_source_id,v_amount,v_status,v_confirmation,p_actor)
 on conflict(inquiry_id) do update set revision=excluded.revision,document_id=excluded.document_id,source_kind=excluded.source_kind,
  source_id=excluded.source_id,amount_minor=excluded.amount_minor,status=excluded.status,confirmation_event_id=excluded.confirmation_event_id,updated_at=now(),updated_by=p_actor;
 return jsonb_build_object('revision',v_next,'status',v_status,'already_committed',false);
end $$;

create function public.paui133_register_invoice(p_actor uuid,p_case uuid,p_expected_revision bigint,p_operation uuid,
 p_invoice uuid,p_document uuid,p_filename text,p_content_base64 text,p_sha256 text,p_amount_minor bigint,
 p_activate boolean,p_carry_confirmation boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_previous public.paui133_invoice_revisions%rowtype;v_bytes bytea;v_number integer;v_selected jsonb;
begin
 perform public.pa_v5_assert_admin(p_actor);
 if p_operation is null or p_invoice is null or p_document is null or p_activate is null or p_carry_confirmation is null
  or p_expected_revision is null or p_expected_revision<0 or p_amount_minor is null or p_amount_minor<=0
  or char_length(coalesce(p_filename,'')) not between 1 and 500 or p_filename ~ E'[\r\n]'
  or coalesce(p_sha256,'') !~ '^[a-f0-9]{64}$' or coalesce(p_content_base64,'') !~ '^[A-Za-z0-9+/]+={0,2}$'
  or (not p_activate and p_carry_confirmation) then raise exception 'invalid_billing'; end if;
 begin v_bytes:=decode(p_content_base64,'base64');exception when others then raise exception 'invalid_billing';end;
 if octet_length(v_bytes) not between 20 and 1500000 or encode(sha256(v_bytes),'hex')<>p_sha256 then raise exception 'document_identity_mismatch';end if;
 perform 1 from public.pa_inquiries where id=p_case and deleted_at is null for update;if not found then raise exception 'case_unavailable';end if;
 select * into v_previous from public.paui133_invoice_revisions where operation_id=p_operation;
 if found then
  if v_previous.inquiry_id is distinct from p_case or v_previous.id is distinct from p_invoice or v_previous.document_id is distinct from p_document
   or v_previous.amount_minor is distinct from p_amount_minor or v_previous.created_by is distinct from p_actor
   or not exists(select 1 from public.pa_commercial_documents where id=p_document and inquiry_id=p_case and sha256=p_sha256 and original_filename=p_filename)
   or not exists(select 1 from public.pa_inquiry_audit where inquiry_id=p_case and action='paui133_invoice_registered' and details->>'operation_id'=p_operation::text
    and details->>'activate'=p_activate::text and details->>'carry_confirmation'=p_carry_confirmation::text and details->>'expected_revision'=p_expected_revision::text)
  then raise exception 'idempotency_payload_mismatch';end if;
  return jsonb_build_object('id',v_previous.id,'revision_number',v_previous.revision_number,'already_committed',true);
 end if;
 select coalesce(max(revision_number),0)+1 into v_number from public.paui133_invoice_revisions where inquiry_id=p_case;
 insert into public.pa_commercial_documents(id,inquiry_id,document_kind,source_kind,original_filename,mime_type,content,sha256,created_by)
 values(p_document,p_case,'invoice','private_upload',p_filename,'application/pdf',v_bytes,p_sha256,p_actor);
 insert into public.paui133_invoice_revisions(id,inquiry_id,revision_number,document_id,amount_minor,operation_id,created_by)
 values(p_invoice,p_case,v_number,p_document,p_amount_minor,p_operation,p_actor);
 if p_activate then
  v_selected:=public.paui133_select_payment_basis(p_actor,p_case,p_expected_revision,p_operation,'invoice',p_invoice,p_document,p_amount_minor,p_carry_confirmation);
 end if;
 insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details)
 values(p_case,p_actor,'paui133_invoice_registered',jsonb_build_object('operation_id',p_operation,'invoice_id',p_invoice,'document_id',p_document,
  'activate',p_activate,'carry_confirmation',p_carry_confirmation,'expected_revision',p_expected_revision));
 return jsonb_build_object('id',p_invoice,'revision_number',v_number,'selected',v_selected,'already_committed',false);
end $$;
revoke all on function public.paui133_register_invoice(uuid,uuid,bigint,uuid,uuid,uuid,text,text,text,bigint,boolean,boolean) from public,anon,authenticated;
grant execute on function public.paui133_register_invoice(uuid,uuid,bigint,uuid,uuid,uuid,text,text,text,bigint,boolean,boolean) to service_role;

create function public.paui133_confirm_payment(p_actor uuid,p_case uuid,p_expected_revision bigint,p_operation uuid,p_method text,p_payment_date date,p_review_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_basis public.paui133_payment_basis%rowtype;v_prior public.paui133_payment_basis_events%rowtype;v_legacy public.pa_case_commercial_state%rowtype;v_event uuid:=gen_random_uuid();
begin
 perform public.pa_v5_assert_admin(p_actor);
 if p_operation is null or p_method not in ('cash','bank_transfer') or (p_payment_date is not null and p_payment_date>(clock_timestamp() at time zone 'Asia/Tokyo')::date) then raise exception 'invalid_payment_confirmation'; end if;
 perform 1 from public.pa_inquiries where id=p_case and deleted_at is null for update;if not found then raise exception 'case_unavailable'; end if;
 select * into v_prior from public.paui133_payment_basis_events where operation_id=p_operation;
 if found then
  if v_prior.inquiry_id is distinct from p_case or v_prior.event_kind<>'confirmed' or v_prior.created_by is distinct from p_actor
   or v_prior.method is distinct from p_method or v_prior.payment_date is distinct from p_payment_date or v_prior.reason is distinct from nullif(btrim(coalesce(p_review_reason,'')),'')
   or v_prior.evidence->>'previous_revision' is distinct from p_expected_revision::text then raise exception 'idempotency_payload_mismatch';end if;
  return jsonb_build_object('revision',v_prior.revision,'already_committed',true);
 end if;
 select * into v_basis from public.paui133_payment_basis where inquiry_id=p_case for update;
 if not found or v_basis.revision is distinct from p_expected_revision then raise exception 'payment_basis_changed'; end if;
 v_legacy:=public.pa_v5_state(p_case);
 if v_basis.status not in ('unconfirmed','review') or ((v_basis.status='review' or v_legacy.settlement_state='difference_review') and char_length(btrim(coalesce(p_review_reason,''))) not between 1 and 2000)
  then raise exception 'payment_confirmation_review_required'; end if;
 if char_length(coalesce(p_review_reason,''))>2000 then raise exception 'invalid_payment_confirmation'; end if;
 insert into public.paui133_payment_basis_events(id,inquiry_id,operation_id,revision,event_kind,document_id,source_kind,source_id,amount_minor,method,payment_date,reason,evidence,created_by)
 values(v_event,p_case,p_operation,p_expected_revision+1,'confirmed',v_basis.document_id,v_basis.source_kind,v_basis.source_id,v_basis.amount_minor,p_method,p_payment_date,nullif(btrim(coalesce(p_review_reason,'')),''),jsonb_build_object('previous_revision',p_expected_revision,'previous_status',v_basis.status,'legacy_settlement_reviewed',v_legacy.settlement_state='difference_review','legacy_state_revision',v_legacy.revision),p_actor);
 update public.paui133_payment_basis set revision=revision+1,status='confirmed',confirmation_event_id=v_event,updated_at=now(),updated_by=p_actor where inquiry_id=p_case;
 return jsonb_build_object('revision',p_expected_revision+1,'status','confirmed','already_committed',false);
end $$;

create function public.paui133_cancel_payment_confirmation(p_actor uuid,p_case uuid,p_expected_revision bigint,p_operation uuid,p_reason text)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_basis public.paui133_payment_basis%rowtype;v_prior public.paui133_payment_basis_events%rowtype;v_event uuid:=gen_random_uuid();
begin
 perform public.pa_v5_assert_admin(p_actor);
 if p_operation is null or char_length(btrim(coalesce(p_reason,''))) not between 1 and 2000 then raise exception 'confirmation_cancel_reason_required'; end if;
 perform 1 from public.pa_inquiries where id=p_case and deleted_at is null for update;if not found then raise exception 'case_unavailable'; end if;
 select * into v_prior from public.paui133_payment_basis_events where operation_id=p_operation;
 if found then
  if v_prior.inquiry_id is distinct from p_case or v_prior.event_kind<>'confirmation_cancelled' or v_prior.created_by is distinct from p_actor
   or v_prior.reason is distinct from btrim(p_reason) or v_prior.evidence->>'previous_revision' is distinct from p_expected_revision::text then raise exception 'idempotency_payload_mismatch';end if;
  return jsonb_build_object('revision',v_prior.revision,'already_committed',true);
 end if;
 select * into v_basis from public.paui133_payment_basis where inquiry_id=p_case for update;
 if not found or v_basis.revision is distinct from p_expected_revision then raise exception 'payment_basis_changed'; end if;
 if v_basis.status<>'confirmed' or v_basis.confirmation_event_id is null then raise exception 'payment_confirmation_not_found'; end if;
 insert into public.paui133_payment_basis_events(id,inquiry_id,operation_id,revision,event_kind,document_id,source_kind,source_id,amount_minor,reason,evidence,created_by)
 values(v_event,p_case,p_operation,p_expected_revision+1,'confirmation_cancelled',v_basis.document_id,v_basis.source_kind,v_basis.source_id,v_basis.amount_minor,btrim(p_reason),jsonb_build_object('previous_revision',p_expected_revision,'confirmation_event_id',v_basis.confirmation_event_id),p_actor);
 update public.paui133_payment_basis set revision=revision+1,status='unconfirmed',confirmation_event_id=null,updated_at=now(),updated_by=p_actor where inquiry_id=p_case;
 return jsonb_build_object('revision',p_expected_revision+1,'status','unconfirmed','already_committed',false);
end $$;
revoke all on function public.paui133_select_payment_basis(uuid,uuid,bigint,uuid,text,uuid,uuid,bigint,boolean),public.paui133_confirm_payment(uuid,uuid,bigint,uuid,text,date,text),public.paui133_cancel_payment_confirmation(uuid,uuid,bigint,uuid,text) from public,anon,authenticated;
grant execute on function public.paui133_select_payment_basis(uuid,uuid,bigint,uuid,text,uuid,uuid,bigint,boolean),public.paui133_confirm_payment(uuid,uuid,bigint,uuid,text,date,text),public.paui133_cancel_payment_confirmation(uuid,uuid,bigint,uuid,text) to service_role;

-- Closing is a separate Owner attestation and never creates payment evidence.
create function public.paui133_close_business_case(p_actor uuid,p_case uuid,p_expected_revision bigint,p_operation uuid,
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
revoke all on function public.paui133_close_business_case(uuid,uuid,bigint,uuid,text,text) from public,anon,authenticated;
grant execute on function public.paui133_close_business_case(uuid,uuid,bigint,uuid,text,text) to service_role;

-- Existing payment-and-close RPCs must not bypass the separate business
-- completion checks. The existing guarded recontact-close transaction sets
-- its own recontact marker in the same status update and remains available.
create function public.paui133_guard_business_close() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if old.status is distinct from 'closed' and new.status='closed' and to_jsonb(new)->>'case_type'='PA_EVENT'
  and to_jsonb(new)->>'recontact_closed_at' is null
  and coalesce(current_setting('ara_tech.paui133_close_case',true),'')<>new.id::text
 then raise exception 'business_completion_required';end if;
 return new;
end $$;
revoke all on function public.paui133_guard_business_close() from public,anon,authenticated;
create trigger paui133_guard_business_close_before_update before update of status on public.pa_inquiries
 for each row execute function public.paui133_guard_business_close();
commit;
