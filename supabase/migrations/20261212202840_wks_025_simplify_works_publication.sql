begin;

create or replace function public.reset_work_image_confirmation_on_change()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  if nullif(btrim(new.flyer_path), '') is distinct from nullif(btrim(old.flyer_path), '')
    or new.public_image_source_url is distinct from old.public_image_source_url
    or new.public_image_sha256 is distinct from old.public_image_sha256
  then
    -- Retain restrictions when the bytes cannot be shown to be different.
    new.image_usage_status := case
      when new.image_usage_status = 'not_permitted' or (old.image_usage_status = 'not_permitted'
        and (old.public_image_sha256 is null or new.public_image_sha256 is null
          or new.public_image_sha256 = old.public_image_sha256)) then 'not_permitted'
      else 'unknown'
    end;
    new.image_publication_confirmed_at := null;
    new.image_publication_confirmed_by := null;
    if new.image_owner_instruction_ref is not distinct from old.image_owner_instruction_ref
      and (new.public_image_source_url is distinct from old.public_image_source_url
        or new.public_image_sha256 is distinct from old.public_image_sha256
        or old.public_image_sha256 is null)
    then
      new.image_owner_instruction_ref := null;
    end if;
  end if;
  return new;
end;
$$;

CREATE OR REPLACE FUNCTION public.set_work_image_publication_confirmation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $body$
declare
  v_image_changed boolean;
begin
  if new.image_usage_status = 'not_permitted' then
    new.use_image_on_public_page := false;
  end if;
  if tg_op = 'INSERT' then
    v_image_changed := new.use_image_on_public_page;
  else
    v_image_changed := old.use_image_on_public_page is distinct from new.use_image_on_public_page
      or (new.use_image_on_public_page and (
        new.flyer_path is distinct from old.flyer_path
        or new.public_image_source_url is distinct from old.public_image_source_url
        or new.public_image_sha256 is distinct from old.public_image_sha256
        or new.image_usage_status is distinct from old.image_usage_status
        or old.image_publication_confirmed_at is null
        or old.image_publication_confirmed_by is null
      ) and (not old.is_published or new.flyer_path is distinct from old.flyer_path));
  end if;
  if v_image_changed then
    if new.use_image_on_public_page then
      if auth.uid() is null or not public.is_work_admin()
        or new.image_usage_status is distinct from 'confirmed' and new.image_usage_status is distinct from 'unknown'
        or not coalesce(new.public_image_sha256 ~ '^[0-9a-f]{64}$', false)
        or not exists (select from storage.objects where bucket_id = 'work-flyers' and name = new.flyer_path)
      then
        raise exception 'verified flyer required' using errcode = '23514';
      end if;
      new.image_publication_confirmed_at := now();
      new.image_publication_confirmed_by := auth.uid();
    else
      new.image_publication_confirmed_at := null;
      new.image_publication_confirmed_by := null;
    end if;
  end if;
  return new;
end;
$body$;

CREATE OR REPLACE FUNCTION public.audit_work_candidate_image_selection()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $body$
declare
  v_selection_changed boolean;
  v_image_changed boolean;
  v_action text;
begin
  if tg_op = 'INSERT' then
    v_selection_changed := new.use_image_on_public_page;
    v_image_changed := false;
  else
    v_selection_changed := old.use_image_on_public_page is distinct from new.use_image_on_public_page;
    v_image_changed := new.use_image_on_public_page and (
      old.flyer_path is distinct from new.flyer_path
      or old.public_image_source_url is distinct from new.public_image_source_url
      or old.public_image_sha256 is distinct from new.public_image_sha256
      or old.image_owner_instruction_ref is distinct from new.image_owner_instruction_ref
      or old.image_usage_status is distinct from new.image_usage_status
    );
  end if;
  if not v_selection_changed and not v_image_changed then return new; end if;
  if not new.use_image_on_public_page and tg_op = 'INSERT' then return new; end if;

  v_action := case
    when not new.use_image_on_public_page then 'public_image_deselected'
    when tg_op = 'UPDATE' and old.use_image_on_public_page then 'public_image_reconfirmed'
    else 'public_image_selected'
  end;

  insert into public.work_candidate_image_audit (
    work_id, actor_user_id, action, selected, candidate_hash,
    source_url, flyer_path, image_sha256, details
  ) values (
    new.id,
    auth.uid(),
    v_action,
    new.use_image_on_public_page,
    new.candidate_hash,
    case when new.use_image_on_public_page or tg_op = 'INSERT' then new.public_image_source_url else old.public_image_source_url end,
    case when new.use_image_on_public_page or tg_op = 'INSERT' then new.flyer_path else old.flyer_path end,
    case when new.use_image_on_public_page or tg_op = 'INSERT' then new.public_image_sha256 else old.public_image_sha256 end,
    jsonb_build_object(
      'review_image_url', coalesce(new.review_image_url, old.review_image_url),
      'image_usage_status', new.image_usage_status,
      'owner_instruction_ref', coalesce(new.image_owner_instruction_ref, old.image_owner_instruction_ref),
      'confirmation_at', new.image_publication_confirmed_at
    )
  );
  return new;
end;
$body$;

-- Check stored objects through the existing admin-only trigger/RPC. Do not expose a storage lookup.
create function public.work_has_publishable_flyer(p_work public.work_posts)
returns boolean
language sql
stable
set search_path = pg_catalog, public
as $$
  select coalesce(p_work.use_image_on_public_page
    and p_work.image_usage_status in ('unknown', 'confirmed')
    and p_work.public_image_sha256 ~ '^[0-9a-f]{64}$'
    and p_work.image_publication_confirmed_at is not null
    and p_work.image_publication_confirmed_by is not null
    and exists (select from storage.objects where bucket_id = 'work-flyers' and name = p_work.flyer_path), false)
$$;

revoke all on function public.work_has_publishable_flyer(public.work_posts) from public, anon, authenticated;

create function public.guard_work_first_publication()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_first_publication boolean;
  v_flyer_changed boolean := false;
begin
  if tg_op = 'INSERT' then
    v_first_publication := new.is_published;
  else
    v_first_publication := new.is_published and not old.is_published;
    v_flyer_changed := new.is_published and old.is_published
      and (new.flyer_path is distinct from old.flyer_path or
           new.use_image_on_public_page is distinct from old.use_image_on_public_page);
  end if;
  if tg_op = 'UPDATE' and old.image_usage_status = 'not_permitted'
    and (old.public_image_sha256 is null or old.public_image_sha256 is not distinct from new.public_image_sha256)
    and (v_first_publication or v_flyer_changed or new.image_usage_status is distinct from old.image_usage_status)
  then
    raise exception 'recorded flyer restriction' using errcode = '23514';
  end if;
  if v_first_publication or (v_flyer_changed and new.image_usage_status is distinct from 'not_permitted') then
    if auth.uid() is null or not public.is_work_admin() or not public.work_has_publishable_flyer(new) then
      raise exception 'verified flyer required for publication' using errcode = '23514';
    end if;
  end if;
  if v_first_publication then
    if new.event_date is null then
      raise exception 'event date required for publication' using errcode = '23514';
    end if;
    new.candidate_hash := public.work_candidate_content_hash(new);
    new.approved_hash := new.candidate_hash;
    new.approved_by := auth.uid();
    new.approved_at := now();
  end if;
  return new;
end;
$$;

revoke all on function public.guard_work_first_publication() from public, anon, authenticated;

-- Enforce the same event identity for concurrent saves. Existing rows with an
-- unchanged identity can still be edited, including historically duplicated rows.
create function public.guard_work_duplicate_event()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_title text := lower(regexp_replace(btrim(new.title), '[[:space:]]+', ' ', 'g'));
  v_venue text := lower(regexp_replace(btrim(coalesce(new.venue, '')), '[[:space:]]+', ' ', 'g'));
begin
  if auth.uid() is null or not public.is_work_admin() then return new; end if;
  if new.event_date is null or v_title is null or v_title = '' then return new; end if;
  if tg_op = 'UPDATE'
    and new.event_date is not distinct from old.event_date
    and v_title is not distinct from lower(regexp_replace(btrim(old.title), '[[:space:]]+', ' ', 'g'))
    and v_venue is not distinct from lower(regexp_replace(btrim(coalesce(old.venue, '')), '[[:space:]]+', ' ', 'g'))
  then return new; end if;

  perform pg_advisory_xact_lock(hashtextextended('WORKS:' || new.event_date::text || ':' || v_title || ':' || v_venue, 0));
  if exists (
    select from public.work_posts w where w.id is distinct from new.id and w.event_date = new.event_date
      and lower(regexp_replace(btrim(w.title), '[[:space:]]+', ' ', 'g')) = v_title
      and lower(regexp_replace(btrim(coalesce(w.venue, '')), '[[:space:]]+', ' ', 'g')) = v_venue
  ) then
    raise exception 'duplicate WORKS event' using errcode = '23505';
  end if;
  return new;
end;
$$;

revoke all on function public.guard_work_duplicate_event() from public, anon, authenticated;

create trigger work_posts_guard_duplicate_event
before insert or update of title, event_date, venue on public.work_posts
for each row execute function public.guard_work_duplicate_event();

-- After image evidence and slug normalization. Old rows are not rewritten.
create trigger zzz_works_guard_publication
before insert or update on public.work_posts
for each row execute function public.guard_work_first_publication();

CREATE OR REPLACE FUNCTION public.publish_work_candidate(p_work_id bigint, p_candidate_hash text)
 RETURNS TABLE(result text, work_id bigint, public_slug text, approved_candidate_hash text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $body$
declare
  v_work public.work_posts%rowtype;
begin
  if not public.is_work_admin() then
    return query select 'not_authorized'::text, null::bigint, null::text, null::text;
    return;
  end if;

  select * into v_work from public.work_posts where id = p_work_id for update;
  if not found then
    return query select 'not_found'::text, null::bigint, null::text, null::text;
    return;
  end if;
  if v_work.publication_review_status is distinct from 'publication_pending_approval' or v_work.is_published then
    return query select 'invalid_state'::text, v_work.id, v_work.slug, v_work.candidate_hash;
    return;
  end if;
  if p_candidate_hash is null or p_candidate_hash is distinct from v_work.candidate_hash then
    return query select 'candidate_changed'::text, v_work.id, v_work.slug, v_work.candidate_hash;
    return;
  end if;
  if coalesce(btrim(v_work.title), '') = '' or v_work.event_date is null
    or (v_work.lifecycle_status = 'upcoming' and (
      coalesce(btrim(v_work.performer_name), '') = ''
      or coalesce(btrim(v_work.venue), '') = ''
      or coalesce(btrim(v_work.area), '') = ''
      or coalesce(btrim(v_work.official_announcement_url), '') !~ '^https://[^[:space:]]+$'
    ))
    or (cardinality(coalesce(v_work.service_types, '{}'::text[])) = 0
      and cardinality(coalesce(v_work.assignment_items, '{}'::text[])) = 0
      and cardinality(coalesce(v_work.role_types, '{}'::text[])) = 0
      and v_work.role_type is null)
  then
    return query select 'validation_failed'::text, v_work.id, v_work.slug, v_work.candidate_hash;
    return;
  end if;
  if v_work.lifecycle_status = 'upcoming'
    and v_work.event_date < (now() at time zone 'Asia/Tokyo')::date then
    return query select 'event_date_past'::text, v_work.id, v_work.slug, v_work.candidate_hash;
    return;
  end if;
  if not public.work_has_publishable_flyer(v_work) then
    return query select 'image_not_ready'::text, v_work.id, v_work.slug, v_work.candidate_hash;
    return;
  end if;

  update public.work_posts
  set approved_hash = v_work.candidate_hash,
      approved_at = now(),
      approved_by = auth.uid(),
      publication_review_status = null,
      announcement_confirmed_on = case when v_work.lifecycle_status = 'upcoming'
        then (now() at time zone 'Asia/Tokyo')::date else v_work.announcement_confirmed_on end,
      is_published = true,
      publish_at = null,
      rejected_at = null,
      rejected_by = null
  where id = v_work.id;

  return query select 'published'::text, v_work.id, v_work.slug, v_work.candidate_hash;
end;
$body$;

notify pgrst, 'reload schema';

commit;
