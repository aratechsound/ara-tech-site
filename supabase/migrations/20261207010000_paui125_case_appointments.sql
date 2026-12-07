create table public.pa_case_appointments (
  id uuid primary key default gen_random_uuid(),
  inquiry_id uuid not null references public.pa_inquiries(id),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  appointment_date date not null,
  start_time time not null,
  end_time time,
  location text check (location is null or char_length(location) <= 500),
  memo text check (memo is null or char_length(memo) <= 4000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_time is null or end_time >= start_time)
);

create index pa_case_appointments_case_date_idx
  on public.pa_case_appointments (inquiry_id, appointment_date, start_time, id);
create index pa_case_appointments_date_idx
  on public.pa_case_appointments (appointment_date, start_time, id);

alter table public.pa_case_appointments enable row level security;
create policy "PA admins manage appointments" on public.pa_case_appointments
  for all to authenticated
  using (public.is_work_admin())
  with check (public.is_work_admin() and exists (
    select 1 from public.pa_inquiries i
    where i.id = inquiry_id and i.deleted_at is null
  ));

revoke all on public.pa_case_appointments from public, anon, authenticated;
grant select, delete on public.pa_case_appointments to authenticated;
grant insert (inquiry_id, title, appointment_date, start_time, end_time, location, memo)
  on public.pa_case_appointments to authenticated;
grant update (title, appointment_date, start_time, end_time, location, memo)
  on public.pa_case_appointments to authenticated;

create function public.paui125_touch_appointment() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 millisecond');
  return new;
end;
$$;
revoke all on function public.paui125_touch_appointment() from public, anon, authenticated;
create trigger paui125_touch_appointment before update on public.pa_case_appointments
  for each row execute function public.paui125_touch_appointment();

-- Keep appointments during trash and restore. The established purge function
-- sets this transaction-local mode before permanently deleting the case.
create function public.paui125_purge_case_appointments() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if current_setting('app.pa_case_delete_mode', true) is distinct from 'purge' then
    raise exception 'case purge required' using errcode = '42501';
  end if;
  delete from public.pa_case_appointments where inquiry_id = old.id;
  return old;
end;
$$;
revoke all on function public.paui125_purge_case_appointments() from public, anon, authenticated;
create trigger paui125_purge_case_appointments before delete on public.pa_inquiries
  for each row execute function public.paui125_purge_case_appointments();
