-- Optimistic concurrency for the conversation engine: two messages arriving together must not
-- overwrite each other's state. Writers update "where state_version = <read version>".
alter table public.conversations add column state_version integer not null default 0;
-- Web visitors are rate limited per conversation.
alter table public.conversations add column inbound_count integer not null default 0;

-- Availability check for the approval screen: is the requested time workable, ignoring this
-- request's own hold and other pending holds (staff are deciding between them)?
create or replace function public.check_request_availability(p_request uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r public.appointment_requests%rowtype; a public.appointments%rowtype; v_start timestamptz; v_staff uuid;
begin
  select * into r from public.appointment_requests where id = p_request;
  if not found or not app_private.has_role(r.salon_id, '{owner,manager,receptionist}') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  select * into a from public.appointments where id = r.appointment_id;
  v_start := coalesce(r.requested_starts_at, a.starts_at);
  v_staff := app_private.find_free_staff(r.salon_id, a.service_id, v_start, a.id, true);
  return jsonb_build_object(
    'available', v_staff is not null,
    'suggested_staff_id', v_staff,
    'competing_pending', (
      select count(*) from public.appointments o
      where o.salon_id = r.salon_id and o.id <> a.id and o.status = 'PENDING_APPROVAL'
        and tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(v_start, v_start + (a.ends_at - a.starts_at), '[)')
    )
  );
end $$;
revoke execute on function public.check_request_availability(uuid) from public, anon;
grant execute on function public.check_request_availability(uuid) to authenticated, service_role;
