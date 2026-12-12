-- Candidate only. The attachment table is provided by PAUI-132 migration 0900;
-- invoke only after the complete candidate migration set has been applied.
begin;
create function public.paui133_queue_invoice_mail(p_actor uuid,p_case uuid,p_invoice uuid,p_expected_basis_revision bigint,p_operation uuid,
 p_recipient text,p_subject text,p_body text,p_binding jsonb,p_files jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_case public.pa_inquiries%rowtype;v_basis public.paui133_payment_basis%rowtype;v_invoice public.paui133_invoice_revisions%rowtype;
 v_doc public.pa_commercial_documents%rowtype;v_previous public.pa_commercial_outbox%rowtype;v_job uuid:=gen_random_uuid();
 v_manifest jsonb;v_entry jsonb;v_file jsonb;v_bytes bytea;v_total bigint;v_i integer;
begin
 perform public.pa_v5_assert_admin(p_actor);
 if p_operation is null or p_expected_basis_revision is null or p_expected_basis_revision<0
  or p_recipient !~ '^[^[:space:]@<>(),;:"\[\]\\]+@[^[:space:]@<>(),;:"\[\]\\]+\.[^[:space:]@<>(),;:"\[\]\\]+$'
  or char_length(p_recipient)>320 or char_length(coalesce(p_subject,'')) not between 1 and 240 or p_subject ~ E'[\r\n]'
  or char_length(coalesce(p_body,'')) not between 1 and 20000 or jsonb_typeof(p_binding) is distinct from 'object'
  or p_binding->>'delivery_mode' is distinct from 'new_message' or p_binding->>'purpose' is distinct from 'invoice'
  or p_binding->>'actor_id' is distinct from p_actor::text or coalesce(p_binding->>'paui132_draft_fingerprint','') !~ '^[a-f0-9]{64}$'
  or p_binding->>'basis_revision' is distinct from p_expected_basis_revision::text
  or jsonb_typeof(p_binding->'invoice_delivery_ids') is distinct from 'array'
  or jsonb_typeof(p_binding->'paui132_reference_attachments') is distinct from 'array' or jsonb_typeof(p_files) is distinct from 'array'
 then raise exception 'invalid_billing_mail'; end if;
 select * into v_case from public.pa_inquiries where id=p_case and deleted_at is null for update;
 if not found or v_case.status in ('closed','declined','schedule_unavailable','on_hold') then raise exception 'case_unavailable';end if;
 select * into v_previous from public.pa_commercial_outbox where operation_id=p_operation;
 if found then
  if v_previous.inquiry_id is distinct from p_case or v_previous.job_kind<>'invoice' or v_previous.aggregate_id is distinct from p_invoice
   or v_previous.recipient is distinct from p_recipient or v_previous.subject is distinct from p_subject or v_previous.body_text is distinct from p_body
   or v_previous.reply_binding is distinct from p_binding then raise exception 'idempotency_payload_mismatch';end if;
  return jsonb_build_object('outbox_id',v_previous.id,'state',v_previous.state,'already_committed',true);
 end if;
 select * into v_basis from public.paui133_payment_basis where inquiry_id=p_case for update;
 if coalesce(v_basis.revision,0)<>p_expected_basis_revision then raise exception 'payment_basis_changed';end if;
 select * into v_invoice from public.paui133_invoice_revisions where id=p_invoice and inquiry_id=p_case;
 select * into v_doc from public.pa_commercial_documents where id=v_invoice.document_id and inquiry_id=p_case;
 if v_doc.id is null or v_doc.mime_type<>'application/pdf' or encode(sha256(v_doc.content),'hex')<>v_doc.sha256
  or exists(select 1 from public.pa_billings where id=p_invoice) then raise exception 'document_identity_mismatch';end if;
 if p_binding->'invoice_delivery_ids' is distinct from (select coalesce(jsonb_agg(x.id::text order by x.id::text),'[]'::jsonb)
  from public.pa_commercial_outbox x where x.inquiry_id=p_case and x.job_kind='invoice' and x.aggregate_id=p_invoice)
 then raise exception 'stale_confirmation_preview';end if;
 if exists(select 1 from public.pa_commercial_outbox x where x.inquiry_id=p_case and x.job_kind='invoice' and x.aggregate_id=p_invoice
  and (x.state='queued' or public.paui114_estimate_delivery_requires_review(x))) then raise exception 'delivery_outcome_unresolved';end if;
 v_manifest:=p_binding->'paui132_reference_attachments';
 if jsonb_array_length(v_manifest)<>jsonb_array_length(p_files) then raise exception 'invalid_billing_mail';end if;
 insert into public.pa_commercial_outbox(id,inquiry_id,operation_id,job_kind,aggregate_id,recipient,subject,body_text,reply_binding,attachment_ids)
 values(v_job,p_case,p_operation,'invoice',p_invoice,p_recipient,p_subject,p_body,p_binding,array[v_doc.id]);
 v_total:=octet_length(v_doc.content);
 for v_i in 0..jsonb_array_length(p_files)-1 loop
  v_file:=p_files->v_i;v_entry:=v_manifest->v_i;
  if jsonb_typeof(v_file) is distinct from 'object' or jsonb_typeof(v_entry) is distinct from 'object'
   or v_file->>'filename' is distinct from v_entry->>'filename' or v_file->>'mime_type' is distinct from v_entry->>'mime_type'
   or v_file->>'sha256' is distinct from v_entry->>'sha256' or coalesce(v_entry->>'size','') !~ '^[1-9][0-9]{0,6}$'
   or coalesce(v_file->>'data','') !~ '^[A-Za-z0-9+/]+={0,2}$' then raise exception 'invalid_billing_mail';end if;
  begin v_bytes:=decode(v_file->>'data','base64');exception when others then raise exception 'invalid_billing_mail';end;
  if octet_length(v_bytes)<>(v_entry->>'size')::integer or encode(sha256(v_bytes),'hex') is distinct from v_entry->>'sha256' then raise exception 'document_identity_mismatch';end if;
  v_total:=v_total+octet_length(v_bytes);if v_total>3145728 then raise exception 'reply_attachments_too_large';end if;
  insert into public.paui132_confirmation_attachments(outbox_id,inquiry_id,position,filename,mime_type,content,sha256)
   values(v_job,p_case,v_i,v_entry->>'filename',v_entry->>'mime_type',v_bytes,v_entry->>'sha256');
 end loop;
 insert into public.pa_inquiry_audit(inquiry_id,actor_user_id,action,details)
 values(p_case,p_actor,'paui133_invoice_mail_queued',jsonb_build_object('invoice_id',p_invoice,'operation_id',p_operation,'outbox_id',v_job));
 return jsonb_build_object('outbox_id',v_job,'state','queued','already_committed',false);
end $$;
revoke all on function public.paui133_queue_invoice_mail(uuid,uuid,uuid,bigint,uuid,text,text,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.paui133_queue_invoice_mail(uuid,uuid,uuid,bigint,uuid,text,text,text,jsonb,jsonb) to service_role;

create function public.paui133_check_invoice_mail_claim() returns trigger language plpgsql set search_path=pg_catalog,public as $$
declare v_manifest jsonb;v_doc public.pa_commercial_documents%rowtype;v_count integer;v_total bigint;v_basis_revision bigint;
begin
 if new.job_kind<>'invoice' or new.reply_binding->>'purpose' is distinct from 'invoice' or new.state<>'processing' then return new;end if;
 if old.state='processing' and (new.lease_id is distinct from old.lease_id or old.lease_id is null or old.lease_expires_at is null
  or old.lease_expires_at<=clock_timestamp() or new.lease_expires_at is null or new.lease_expires_at<old.lease_expires_at)
 then raise exception 'outbox_unknown_requires_reconciliation';end if;
 if old.state='failed' and not (old.delivery_state is not distinct from 'failed_before_provider' and old.provider_request_started is false
  and old.provider_response_received is false and old.provider_http_status is null and old.provider_message_id is null and old.provider_thread_id is null)
 then raise exception 'outbox_unknown_requires_reconciliation';end if;
 select revision into v_basis_revision from public.paui133_payment_basis where inquiry_id=new.inquiry_id;
 if coalesce(v_basis_revision,0)::text is distinct from new.reply_binding->>'basis_revision' then raise exception 'payment_basis_changed';end if;
 v_manifest:=new.reply_binding->'paui132_reference_attachments';
 if jsonb_typeof(v_manifest) is distinct from 'array' then raise exception 'document_identity_mismatch';end if;
 select d.* into v_doc from public.paui133_invoice_revisions i join public.pa_commercial_documents d on d.id=i.document_id and d.inquiry_id=i.inquiry_id
  where i.id=new.aggregate_id and i.inquiry_id=new.inquiry_id;
 if v_doc.id is null or new.attachment_ids is distinct from array[v_doc.id] or encode(sha256(v_doc.content),'hex')<>v_doc.sha256
  or exists(select 1 from public.pa_billings where id=new.aggregate_id) then raise exception 'document_identity_mismatch';end if;
 select count(*),coalesce(sum(octet_length(content)),0) into v_count,v_total from public.paui132_confirmation_attachments where outbox_id=new.id and inquiry_id=new.inquiry_id;
 if v_count<>jsonb_array_length(v_manifest) or exists(select 1 from public.paui132_confirmation_attachments a where a.outbox_id=new.id and a.inquiry_id=new.inquiry_id and
  (a.filename is distinct from v_manifest->a.position->>'filename' or a.mime_type is distinct from v_manifest->a.position->>'mime_type'
   or a.sha256 is distinct from v_manifest->a.position->>'sha256' or octet_length(a.content)::text is distinct from v_manifest->a.position->>'size'
   or encode(sha256(a.content),'hex')<>a.sha256)) then raise exception 'document_identity_mismatch';end if;
 if v_total+octet_length(v_doc.content)>3145728 then raise exception 'reply_attachments_too_large';end if;
 return new;
end $$;
revoke all on function public.paui133_check_invoice_mail_claim() from public,anon,authenticated;
create trigger paui133_check_invoice_mail_before_claim before update on public.pa_commercial_outbox for each row execute function public.paui133_check_invoice_mail_claim();

-- The claim and payment actions both lock the case row. Once delivery starts,
-- keep the reviewed basis stable until the provider outcome is recorded.
create function public.paui133_guard_basis_during_invoice_delivery() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
begin
 if exists (select 1 from public.pa_commercial_outbox o where o.inquiry_id=new.inquiry_id
  and o.job_kind='invoice' and o.reply_binding->>'purpose'='invoice' and o.state='processing')
 then raise exception 'invoice_delivery_in_progress'; end if;
 return new;
end $$;
revoke all on function public.paui133_guard_basis_during_invoice_delivery() from public,anon,authenticated;
create trigger paui133_guard_basis_during_invoice_delivery before insert or update on public.paui133_payment_basis
for each row execute function public.paui133_guard_basis_during_invoice_delivery();
commit;
