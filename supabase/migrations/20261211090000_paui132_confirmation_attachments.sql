-- Candidate only: immutable reference attachments for a confirmation outbox.
-- The estimate original remains in pa_commercial_documents and the offer.
-- Applying this migration alone does not enable the new send path.
begin;

create table public.paui132_confirmation_attachments (
  outbox_id uuid not null,
  inquiry_id uuid not null,
  position integer not null check (position >= 0),
  filename text not null check (char_length(filename) between 1 and 500 and filename !~ E'[\\r\\n]'),
  mime_type text not null check (mime_type ~ '^[a-z0-9!#$&^_.+\-]+/[a-z0-9!#$&^_.+\-]+$'),
  content bytea not null check (octet_length(content) between 1 and 3145728),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$' and sha256 = encode(sha256(content),'hex')),
  primary key (outbox_id, position),
  foreign key (outbox_id, inquiry_id) references public.pa_commercial_outbox(id, inquiry_id) on delete restrict
);

create trigger paui132_confirmation_attachments_immutable
  before update or delete on public.paui132_confirmation_attachments
  for each row execute function public.pa_v5_immutable_history();

alter table public.paui132_confirmation_attachments enable row level security;
revoke all on public.paui132_confirmation_attachments from public, anon, authenticated;
grant select on public.paui132_confirmation_attachments to service_role;

-- The issuance transaction must put the complete reference manifest in the
-- immutable reply_binding before calling this function. Dispatch must compare
-- it again before claiming; this migration alone does not change dispatch.
create function public.paui132_store_confirmation_attachments(p_actor uuid, p_case uuid, p_job uuid, p_files jsonb)
returns integer language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_job public.pa_commercial_outbox%rowtype;
  v_manifest jsonb;
  v_item jsonb;
  v_entry jsonb;
  v_bytes bytea;
  v_quote_size integer;
  v_total bigint;
  v_index integer;
begin
  perform public.pa_v5_assert_admin(p_actor);
  select * into v_job from public.pa_commercial_outbox where id=p_job and inquiry_id=p_case for update;
  if not found or v_job.job_kind <> 'confirmation' or v_job.state <> 'queued'
    or v_job.provider_request_started then raise exception 'invalid_confirmation'; end if;
  v_manifest:=v_job.reply_binding->'paui132_reference_attachments';
  if jsonb_typeof(v_manifest) is distinct from 'array' or jsonb_typeof(p_files) is distinct from 'array'
    or jsonb_array_length(v_manifest) <> jsonb_array_length(p_files)
    or exists(select 1 from public.paui132_confirmation_attachments where outbox_id=p_job)
  then raise exception 'invalid_confirmation'; end if;
  select octet_length(o.quote_pdf) into v_quote_size from public.pa_contract_offers o
    where o.id=v_job.aggregate_id and o.inquiry_id=p_case;
  if v_quote_size is null then raise exception 'document_identity_mismatch'; end if;
  v_total:=v_quote_size;
  for v_index in 0..jsonb_array_length(p_files)-1 loop
    v_item:=p_files->v_index;
    v_entry:=v_manifest->v_index;
    if jsonb_typeof(v_item) is distinct from 'object' or jsonb_typeof(v_entry) is distinct from 'object'
      or v_item->>'filename' is distinct from v_entry->>'filename'
      or v_item->>'mime_type' is distinct from v_entry->>'mime_type'
      or v_item->>'sha256' is distinct from v_entry->>'sha256'
      or coalesce(v_item->>'data','') !~ '^[A-Za-z0-9+/]+={0,2}$'
      or coalesce(v_entry->>'size','') !~ '^[1-9][0-9]{0,6}$'
    then raise exception 'invalid_confirmation'; end if;
    begin v_bytes:=decode(v_item->>'data','base64');
    exception when others then raise exception 'invalid_confirmation'; end;
    if octet_length(v_bytes)<>(v_entry->>'size')::integer
      or encode(sha256(v_bytes),'hex') is distinct from v_entry->>'sha256'
    then raise exception 'document_identity_mismatch'; end if;
    v_total:=v_total+octet_length(v_bytes);
    if v_total>3145728 then raise exception 'reply_attachments_too_large'; end if;
    insert into public.paui132_confirmation_attachments(outbox_id,inquiry_id,position,filename,mime_type,content,sha256)
      values(p_job,p_case,v_index,v_entry->>'filename',v_entry->>'mime_type',v_bytes,v_entry->>'sha256');
  end loop;
  return jsonb_array_length(p_files);
end $$;
revoke all on function public.paui132_store_confirmation_attachments(uuid,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.paui132_store_confirmation_attachments(uuid,uuid,uuid,jsonb) to service_role;

create function public.paui132_check_confirmation_attachments() returns trigger
language plpgsql set search_path=pg_catalog,public as $$
declare v_manifest jsonb; v_count integer; v_total bigint;
begin
  if new.job_kind <> 'confirmation' or new.state <> 'processing'
    or not (new.reply_binding ? 'paui132_reference_attachments') then return new; end if;
  v_manifest:=new.reply_binding->'paui132_reference_attachments';
  if jsonb_typeof(v_manifest) is distinct from 'array' then raise exception 'document_identity_mismatch'; end if;
  select count(*),coalesce(sum(octet_length(content)),0) into v_count,v_total
    from public.paui132_confirmation_attachments where outbox_id=new.id and inquiry_id=new.inquiry_id;
  if v_count<>jsonb_array_length(v_manifest) or exists (
    select 1 from public.paui132_confirmation_attachments a
    where a.outbox_id=new.id and a.inquiry_id=new.inquiry_id and (
      a.filename is distinct from v_manifest->a.position->>'filename'
      or a.mime_type is distinct from v_manifest->a.position->>'mime_type'
      or a.sha256 is distinct from v_manifest->a.position->>'sha256'
      or octet_length(a.content)::text is distinct from v_manifest->a.position->>'size'
      or encode(sha256(a.content),'hex')<>a.sha256))
  then raise exception 'document_identity_mismatch'; end if;
  select v_total+octet_length(o.quote_pdf) into v_total from public.pa_contract_offers o
    where o.id=new.aggregate_id and o.inquiry_id=new.inquiry_id;
  if v_total is null or v_total>3145728 then raise exception 'reply_attachments_too_large'; end if;
  return new;
end $$;
create trigger paui132_check_confirmation_attachments_before_claim
  before update on public.pa_commercial_outbox for each row execute function public.paui132_check_confirmation_attachments();

commit;
