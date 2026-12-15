-- PAUI-150. Keep link hashes, IDs, expiry, sessions, and access rules.
-- Apply after staff-link maintenance and verify zero recoverable unrevoked links.
begin;
lock table public.pa_portal_staff_links in access exclusive mode;
do $$
begin
 if exists(select 1 from public.pa_portal_staff_links where token_plaintext is not null and revoked_at is null)
 then raise exception 'paui150_unrevoked_staff_link_requires_encrypted_backfill';end if;
end $$;

alter table public.pa_portal_staff_links add column token_envelope text,
 add constraint pa_staff_token_envelope_shape check(token_envelope is null or
  token_envelope ~ '^v1\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}$');

create function public.pa_portal_staff_manage_link_v3(p_case_id uuid,p_grade text,p_action text,p_token_hash text default null,p_expires_at timestamptz default null,p_timezone text default null,p_event_end_at timestamptz default null,p_envelope text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 if auth.uid() is null or not public.is_work_admin() then raise exception 'not_authorized';end if;
 if exists(select 1 from public.pa_inquiries i where i.id=p_case_id and to_jsonb(i)->>'status'='closed') then raise exception 'portal_not_found';end if;
 if p_action in ('create','rotate') then
  if p_envelope is null or p_envelope !~ '^v1\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}$'
   or p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then raise exception 'invalid_token';end if;
 elsif p_envelope is not null then raise exception 'invalid_staff_action';end if;
 result=public.pa_portal_staff_manage_link(p_case_id,p_grade,p_action,p_token_hash,p_expires_at,p_timezone,p_event_end_at);
 if p_action in ('create','rotate') then
  update public.pa_portal_staff_links l set token_envelope=p_envelope
  where l.token_hash=p_token_hash and l.grade=p_grade and l.revoked_at is null
   and l.portal_id=(select p.id from public.pa_portals p where p.case_id=p_case_id);
  if not found then raise exception 'link_unavailable';end if;
 end if;
 if p_action='status' then result=result||jsonb_build_object('revoked',exists(select 1 from public.pa_portal_staff_links l join public.pa_portals p on p.id=l.portal_id where p.case_id=p_case_id and l.grade=p_grade and l.revoked_at is not null));end if;
 return result;
end $$;

create function public.pa_portal_staff_link_envelope(p_case_id uuid,p_grade text,p_expected_link_id uuid default null,p_expected_token_hash text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare l public.pa_portal_staff_links%rowtype;
begin
 if auth.uid() is null or not public.is_work_admin() then raise exception 'not_authorized';end if;
 if p_grade is null or p_grade not in ('GENERAL','TECHNICAL') or ((p_expected_link_id is null) <> (p_expected_token_hash is null)) then raise exception 'invalid_staff_action';end if;
 select a.* into l from public.pa_portal_staff_links a
 join public.pa_portals p on p.id=a.portal_id join public.pa_inquiries i on i.id=p.case_id
 where p.case_id=p_case_id and a.grade=p_grade and a.revoked_at is null and a.expires_at>now()
 and i.deleted_at is null and to_jsonb(i)->>'case_type'='PA_EVENT' and coalesce(to_jsonb(i)->>'status','')<>'closed'
 and (p_expected_link_id is null or (a.id=p_expected_link_id and a.token_hash=p_expected_token_hash)) for update of a;
 if l.id is null then return jsonb_build_object('ok',false);end if;
 if p_expected_link_id is not null and l.token_envelope is not null then
  insert into public.pa_portal_collaboration_audit(portal_id,action,actor_kind,actor_id,success,detail)
  values(l.portal_id,'staff_link_redisplay','ara_tech',auth.uid(),true,jsonb_build_object('grade',p_grade,'staff_link_id',l.id));
 end if;
 return jsonb_build_object('ok',true,'link_id',l.id,'case_id',p_case_id,'grade',l.grade,'token_hash',l.token_hash,'token_envelope',l.token_envelope);
end $$;

create function public.pa_portal_organizer_staff_manage_link_v2(
 p_session_hash text,p_grade text,p_action text,p_case_id uuid default null,p_portal_ref text default null,
 p_token_hash text default null,p_envelope text default null,p_expected_link_id uuid default null,p_expected_token_hash text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.pa_portal_sessions%rowtype;a public.pa_portal_access_links%rowtype;
 p public.pa_portals%rowtype;i public.pa_inquiries%rowtype;l public.pa_portal_staff_links%rowtype;
 e public.pa_portal_staff_event_settings%rowtype;bound_portal uuid;expiry timestamptz;tz text;new_id uuid;
begin
 if p_session_hash is null or p_session_hash !~ '^[a-f0-9]{64}$' then return jsonb_build_object('ok',false);end if;
 -- Match existing organizer mutation lock order: portal, access link, session.
 select x.portal_id into bound_portal from public.pa_portal_sessions y join public.pa_portal_access_links x on x.id=y.access_link_id where y.session_hash=p_session_hash;
 if bound_portal is null then return jsonb_build_object('ok',false);end if;
 select * into p from public.pa_portals where id=bound_portal for update;
 select x.* into a from public.pa_portal_access_links x join public.pa_portal_sessions y on y.access_link_id=x.id where y.session_hash=p_session_hash for update of x;
 select * into s from public.pa_portal_sessions where session_hash=p_session_hash for update;
 if p.id is null or s.id is null or a.id is null or a.portal_id<>p.id or s.access_link_id<>a.id
  or a.role is distinct from 'organizer' or s.revoked_at is not null or s.expires_at<=now()
  or a.revoked_at is not null or (a.expires_at is not null and a.expires_at<=now()) then return jsonb_build_object('ok',false);end if;
 select * into i from public.pa_inquiries where id=p.case_id and deleted_at is null;
 if i.id is null or to_jsonb(i)->>'case_type' is distinct from 'PA_EVENT' or to_jsonb(i)->>'status'='closed' then return jsonb_build_object('ok',false);end if;
 if (p_case_id is not null and p_case_id<>p.case_id) or (p_portal_ref is not null and p_portal_ref<>p.public_ref)
  then return public.pa_portal_organizer_failure(p.id,a.id,s.id,'staff_link_'||coalesce(p_action,''),'not_permitted');end if;
 if p_grade is null or p_grade not in ('GENERAL','TECHNICAL') or p_action is null or p_action not in ('status','stored_token','create','rotate','revoke') then raise exception 'invalid_staff_action';end if;
 if (p_expected_link_id is null) <> (p_expected_token_hash is null) then raise exception 'invalid_staff_action';end if;
 if p_action not in ('create','rotate') and (p_envelope is not null or p_token_hash is not null) then raise exception 'invalid_staff_action';end if;
 select * into e from public.pa_portal_staff_event_settings where portal_id=p.id;
 tz=coalesce(e.timezone,'Asia/Tokyo');
 if e.event_end_at is not null then expiry=e.event_end_at+interval '24 hours';
 elsif i.event_date is not null then expiry=(i.event_date+1+time '23:59') at time zone tz;end if;
 select * into l from public.pa_portal_staff_links where portal_id=p.id and grade=p_grade and revoked_at is null for update;
 if p_action='status' then return jsonb_build_object('ok',true,'case_id',p.case_id,'exists',l.id is not null,'revoked',exists(select 1 from public.pa_portal_staff_links x where x.portal_id=p.id and x.grade=p_grade and x.revoked_at is not null),'active',coalesce(l.expires_at>now(),false),'grade',p_grade,'expires_at',l.expires_at,'default_expires_at',expiry,'timezone',tz);end if;
 if p_action='stored_token' then
  if l.id is null or l.expires_at<=now() or (p_expected_link_id is not null and (l.id<>p_expected_link_id or l.token_hash<>p_expected_token_hash)) then return jsonb_build_object('ok',false);end if;
  if p_expected_link_id is not null and l.token_envelope is not null then
   insert into public.pa_portal_collaboration_audit(portal_id,action,actor_kind,access_link_id,session_id,success,detail)
   values(p.id,'staff_link_redisplay','organizer',a.id,s.id,true,jsonb_build_object('grade',p_grade,'staff_link_id',l.id));
  end if;
  return jsonb_build_object('ok',true,'link_id',l.id,'case_id',p.case_id,'grade',l.grade,'token_hash',l.token_hash,'token_envelope',l.token_envelope);
 end if;
 if p_action='revoke' then
  update public.pa_portal_staff_links set revoked_at=now() where id=l.id;
  update public.pa_portal_staff_sessions set revoked_at=now() where link_id=l.id and revoked_at is null;
 else
  if expiry is null or expiry<=now() or expiry>now()+interval '366 days' then raise exception 'invalid_expiry';end if;
  if p_action='create' and l.id is not null then raise exception 'active_link_exists';end if;
  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then raise exception 'invalid_token';end if;
  if p_envelope is null or p_envelope !~ '^v1\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{22}$'
  then raise exception 'invalid_token';end if;
  new_id=gen_random_uuid();
  if l.id is not null then
   update public.pa_portal_staff_links set revoked_at=now() where id=l.id;
   update public.pa_portal_staff_sessions set revoked_at=now() where link_id=l.id and revoked_at is null;
  end if;
  -- created_by retains the originating organizer-link issuer FK; it grants no authority.
  -- Actual organizer actor/session is recorded in the existing collaboration audit below.
  insert into public.pa_portal_staff_links(id,portal_id,grade,token_hash,expires_at,created_by,rotated_from,token_envelope)
  values(new_id,p.id,p_grade,p_token_hash,expiry,a.created_by,l.id,p_envelope);
 end if;
 insert into public.pa_portal_collaboration_audit(portal_id,action,actor_kind,access_link_id,session_id,success,detail)
 values(p.id,'staff_link_'||p_action,'organizer',a.id,s.id,true,jsonb_build_object('grade',p_grade,'staff_link_id',coalesce(new_id,l.id)));
 return jsonb_build_object('ok',true,'active',p_action<>'revoke','grade',p_grade,'expires_at',case when p_action='revoke' then null else expiry end,'timezone',tz);
end $$;
-- Disable the old paths before dropping recoverable plaintext from this table.
-- Positional names match the legacy signatures, so old PostgREST calls fail closed.
drop function public.pa_portal_staff_manage_link_v2(uuid,text,text,text,timestamptz,text,timestamptz,text);
drop function public.pa_portal_staff_link_token(uuid,text,uuid,text);
drop function public.pa_portal_organizer_staff_manage_link(text,text,text,uuid,text,text,text,uuid,text);
alter table public.pa_portal_staff_links drop column token_plaintext;

revoke all on function public.pa_portal_staff_manage_link_v3(uuid,text,text,text,timestamptz,text,timestamptz,text),
 public.pa_portal_staff_link_envelope(uuid,text,uuid,text) from public,anon;
grant execute on function public.pa_portal_staff_manage_link_v3(uuid,text,text,text,timestamptz,text,timestamptz,text),
 public.pa_portal_staff_link_envelope(uuid,text,uuid,text) to authenticated;
revoke all on function public.pa_portal_organizer_staff_manage_link_v2(text,text,text,uuid,text,text,text,uuid,text)
 from public,anon,authenticated;
grant execute on function public.pa_portal_organizer_staff_manage_link_v2(text,text,text,uuid,text,text,text,uuid,text) to service_role;
commit;
