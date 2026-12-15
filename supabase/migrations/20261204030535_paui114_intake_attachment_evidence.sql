begin;

alter table public.pa_email_deliveries
  add column attachment_manifest jsonb,
  add column attachment_readback_state text,
  add column attachment_matches jsonb,
  add constraint pa_email_deliveries_attachment_manifest_check check (
    (attachment_manifest is null and attachment_readback_state is null and attachment_matches is null)
    or (message_type = 'content_hearing_follow_up'
      and attachment_manifest is not null
      and jsonb_typeof(attachment_manifest) = 'object'
      and octet_length(attachment_manifest::text) <= 16384
      and attachment_readback_state is not null
      and attachment_readback_state in ('pending', 'fetch_failed', 'verified')
      and (attachment_readback_state = 'verified') = (attachment_matches is not null)
      and (attachment_matches is null or
        (jsonb_typeof(attachment_matches) = 'array' and octet_length(attachment_matches::text) <= 16384)))
  );

commit;
