-- Front-desk control over the outbox. The table itself has no UPDATE grant for staff.

-- Re-queue a FAILED notification. A human decides: a notification marked FAILED after a
-- dispatcher crash may in fact have been delivered, so the UI warns before retrying.
create or replace function public.retry_notification(p_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare n public.notifications%rowtype;
begin
  select * into n from public.notifications where id = p_id for update;
  if not found then raise exception 'NOT_FOUND' using errcode = 'P0002'; end if;
  perform app_private.require_front_desk(n.salon_id);
  if n.status <> 'FAILED' then raise exception 'NOT_FAILED' using errcode = 'P0001'; end if;
  update public.notifications set status = 'PENDING', attempts = 0, next_attempt_at = now() where id = p_id;
  perform app_private.audit(n.salon_id, 'USER', 'notification.retry', 'notification', n.id,
    jsonb_build_object('event', n.event, 'previous_error', left(n.last_error, 300)));
end $$;

-- Mark in-dashboard alerts read (for the current salon only).
create or replace function public.mark_dashboard_notifications_read(p_salon uuid, p_ids uuid[] default null) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare v integer;
begin
  perform app_private.require_front_desk(p_salon);
  update public.notifications set read_at = now()
  where salon_id = p_salon and channel = 'DASHBOARD' and read_at is null and (p_ids is null or id = any (p_ids));
  get diagnostics v = row_count;
  return v;
end $$;

revoke execute on function public.retry_notification(uuid), public.mark_dashboard_notifications_read(uuid, uuid[]) from public, anon;
grant execute on function public.retry_notification(uuid), public.mark_dashboard_notifications_read(uuid, uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------- erasure also removes voice-note files
-- erase_customer now returns the Storage paths of the customer's WhatsApp voice notes so the dashboard can
-- delete the files (Storage objects must be removed through the Storage API, not SQL).
drop function public.erase_customer(uuid);
create function public.erase_customer(p_customer uuid) returns text[]
language plpgsql volatile security definer set search_path = '' as $$
declare c public.customers%rowtype; v_paths text[];
begin
  select * into c from public.customers where id = p_customer for update;
  if not found or not app_private.has_role(c.salon_id, '{owner,manager}') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  select coalesce(array_agg(m.media_path), '{}') into v_paths
    from public.conversation_messages m join public.conversations cv on cv.id = m.conversation_id
    where cv.customer_id = c.id and m.media_path is not null;
  update public.conversation_messages m set content = '[erased]', extraction = null, media_path = null
    from public.conversations cv where cv.id = m.conversation_id and cv.customer_id = c.id;
  update public.whatsapp_messages w set body = null, raw = null, from_wa_id = null, to_wa_id = null
    from public.conversations cv where cv.id = w.conversation_id and cv.customer_id = c.id;
  update public.conversations set wa_id = null, state = '{}', summary = null, session_token_hash = null, closed_at = coalesce(closed_at, now())
    where customer_id = c.id;
  update public.appointments set customer_notes = null where customer_id = c.id;
  update public.appointment_requests set summary = null, details = '{}' where customer_id = c.id;
  update public.notifications set recipient = null, payload = '{}' where customer_id = c.id;
  update public.customers set full_name = null, phone_e164 = null, notes = null, deleted_at = now() where id = c.id;
  perform app_private.audit(c.salon_id, 'USER', 'customer.erased', 'customer', c.id,
    jsonb_build_object('voice_notes', coalesce(array_length(v_paths, 1), 0)));
  return v_paths;
end $$;
revoke execute on function public.erase_customer(uuid) from public, anon;
grant execute on function public.erase_customer(uuid) to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    execute $p$
      create policy voice_notes_manager_delete on storage.objects for delete to authenticated
      using (
        bucket_id = 'voice-notes'
        and app_private.has_role(((storage.foldername(name))[1])::uuid, '{owner,manager}')
      )
    $p$;
  end if;
end $$;
