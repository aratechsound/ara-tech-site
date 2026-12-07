alter table public.pa_inquiries alter column email drop not null;

alter table public.pa_inquiries
  add constraint pa_inquiries_public_email_required
  check (submission_source <> 'public_form' or (email is not null and btrim(email) <> ''));
