-- PAUI-164. Preserve historical acceptance and bind the selected contract profile for new offers.
begin;
create or replace function public.pa_contract_accept(p_token_hash text,p_offer_id uuid,p_snapshot_sha256 text,p_name text,p_agree boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 v_o public.pa_contract_offers%rowtype;
 v_state text;
 v_current uuid;
 v_snapshot jsonb;
 v_now timestamptz;
 v_status text;
 v_source public.pa_commercial_outbox%rowtype;
 v_receipt_job uuid;
begin
 select o.* into v_o from public.pa_contract_offers o join public.pa_contract_tokens t on t.offer_id=o.id where t.token_hash=p_token_hash;
 if not found or v_o.id<>p_offer_id or v_o.estimate_revision_id is null then raise exception 'invalid_link'; end if;
 select status into v_status from public.pa_inquiries where id=v_o.inquiry_id and deleted_at is null for update;
 if not found or v_status in ('closed','cancelled','declined','schedule_unavailable') then raise exception 'case_unavailable'; end if;
 perform public.pa_v5_state(v_o.inquiry_id);
 select current_estimate_revision_id into v_current from public.pa_case_commercial_state where inquiry_id=v_o.inquiry_id for update;
 select state into v_state from public.pa_contract_tokens where offer_id=v_o.id for update;
 select id into v_receipt_job from public.pa_commercial_outbox where job_kind='accept_receipt' and aggregate_id=v_o.id;
 if v_state='accepted' then
   return jsonb_build_object('state','accepted','id',v_o.id,'already_received',true,'outbox_id',v_receipt_job,'actor_id',v_o.issued_by);
 end if;
 if v_state<>'active' or v_current<>v_o.estimate_revision_id then raise exception 'invalid_link'; end if;
 v_now:=clock_timestamp();
 if v_now>=v_o.expires_at then raise exception 'expired_link'; end if;
 if p_snapshot_sha256 is distinct from v_o.snapshot_sha256 then raise exception 'contract_changed'; end if;
 if p_agree is distinct from true or p_name is null or length(trim(p_name)) not between 1 and 120 or p_name~'[[:cntrl:]]' then raise exception 'consent_required'; end if;
 if v_o.quote_sha256<>encode(sha256(v_o.quote_pdf),'hex') then raise exception 'quote_identity_mismatch'; end if;
 v_snapshot:=v_o.snapshot||jsonb_build_object(
   'confirmer_name',trim(p_name),'confirmed_at',v_now,
   'confirmed_at_jst',to_char(v_now at time zone 'Asia/Tokyo','YYYY-MM-DD HH24:MI:SS')||' JST','agreed',true,
   'acceptance',jsonb_build_object('confirmer_name',trim(p_name),'confirmed_at',v_now,'agreed',true));
 if v_o.snapshot->>'confirmation_mode'='DIRECT_CONFIRM_WITH_ESTIMATE' then
   v_snapshot:=v_snapshot||jsonb_build_object('explicit_consent',jsonb_build_object(
     'estimate_revision_id',v_o.estimate_revision_id,'amount_minor',v_o.snapshot->'estimate'->'amount_minor',
     'quote_sha256',v_o.quote_sha256,'terms_version',v_o.snapshot->'terms'->>'terms_version',
     'estimate',true,'cancellation',true,'payment',true,'formal_order',true,'confirmed_at',v_now)
     ||case when v_o.snapshot->'terms'->>'contract_type' is null then '{}'::jsonb else jsonb_build_object(
       'contract_type',v_o.snapshot->'terms'->>'contract_type','terms_sha256',v_o.snapshot->'terms'->>'terms_sha256',
       'offer_snapshot_sha256',v_o.snapshot_sha256) end);
 end if;
 insert into public.pa_contracts values(v_o.id,v_o.inquiry_id,v_o.version,v_now,v_snapshot,encode(sha256(convert_to(v_snapshot::text,'UTF8')),'hex'));
 update public.pa_contract_tokens set state='accepted' where offer_id=v_o.id;
 update public.pa_case_progress set formal_contract_id=v_o.id,booking_confirmed_on=(v_now at time zone 'Asia/Tokyo')::date,
   estimate_approved_on=(v_now at time zone 'Asia/Tokyo')::date,
   confirmed_event_date=coalesce(v_snapshot->'case'->>'event_date',v_snapshot->>'event_date')::date,
   estimate_amount=coalesce(v_snapshot->'estimate'->>'amount_minor',v_snapshot->>'amount_minor',v_snapshot->>'amount')::numeric,
   current_step=greatest(current_step,9),updated_at=v_now where inquiry_id=v_o.inquiry_id;
 if v_o.snapshot->>'snapshot_schema_version'='PA-FORMAL-V5-20260914-1' then
   select * into v_source from public.pa_commercial_outbox
    where aggregate_id=v_o.id and job_kind='confirmation' order by created_at desc limit 1;
   if not found then raise exception 'invalid_contract'; end if;
   v_receipt_job:=gen_random_uuid();
   insert into public.pa_commercial_outbox(id,inquiry_id,operation_id,job_kind,aggregate_id,recipient,subject,body_text,reply_binding,attachment_ids)
   values(v_receipt_job,v_o.inquiry_id,v_o.id,'accept_receipt',v_o.id,v_source.recipient,
     (case when v_snapshot->'terms'->>'contract_type'='EQUIPMENT_RENTAL' then '【ARA-TECH】機材レンタル契約確認完了｜'
       else '【ARA-TECH】正式受注確認完了｜' end)||(v_snapshot->'case'->>'event_name'),
      (case when btrim(v_snapshot->'customer'->>'contact_name')~'(様|御中|殿|先生|各位)$'
        then btrim(v_snapshot->'customer'->>'contact_name') else btrim(v_snapshot->'customer'->>'contact_name')||' 様' end)
      ||E'\n\nお世話になっております。\nARA-TECHの荒殿（アラドノ）です。\n\nこのたびは正式にご依頼いただき、\nありがとうございます。\n\n「'||(v_snapshot->'case'->>'event_name')||E'」につきまして、\n'
      ||(case when v_snapshot->'terms'->>'contract_type'='EQUIPMENT_RENTAL' then '機材レンタルの正式なご依頼' else '正式受注確認' end)
      ||E'を承りました。\n\nご確認いただいた内容を\nPDFにて添付しておりますので、\nお手元に保管いただけますと幸いです。\n\nご不明な点や、\n今後内容の変更等がございましたら、\nお気軽にご連絡ください。\n\n今後ともよろしくお願いいたします。\n\nARA-TECH\n荒殿',
     v_source.reply_binding-'confirmation_token','{}'::uuid[]);
 end if;
 insert into public.pa_inquiry_audit(inquiry_id,action,details)
 values(v_o.inquiry_id,'formal_contract_accepted',jsonb_build_object('contract_id',v_o.id,'version',v_o.version,'estimate_revision_id',v_o.estimate_revision_id,'confirmed_at',v_now,'receipt_outbox_id',v_receipt_job));
 return jsonb_build_object('state','accepted','id',v_o.id,'already_received',false,'outbox_id',v_receipt_job,'actor_id',v_o.issued_by);
end $$;
commit;
