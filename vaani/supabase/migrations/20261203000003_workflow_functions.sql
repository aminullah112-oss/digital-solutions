-- Workflow functions: availability, request submission, human approval, onboarding,
-- notifications outbox, analytics and privacy operations.
--
-- Concurrency model
--   * Submissions and decisions for one salon take a transaction-scoped advisory lock, so
--     capacity checks and holds are evaluated serially per salon.
--   * The exclusion constraint appointments_no_staff_overlap is the final guarantee that a
--     staff member cannot hold two approved appointments at once.
--   * Notifications are written to an outbox in the same transaction as the decision, so a
--     message can only be sent after the triggering change has committed.

-- ---------------------------------------------------------------- internal helpers
create or replace function app_private.salon_lock(p_salon uuid) returns void
language sql volatile set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('salon:' || p_salon::text, 0))
$$;

create or replace function app_private.audit(
  p_salon uuid, p_actor_type text, p_action text, p_entity_type text, p_entity_id uuid, p_details jsonb default '{}'
) returns void language sql volatile security definer set search_path = '' as $$
  insert into public.audit_logs (salon_id, actor_user_id, actor_type, action, entity_type, entity_id, details)
  values (p_salon, auth.uid(), p_actor_type, p_action, p_entity_type, p_entity_id, coalesce(p_details, '{}'))
$$;

create or replace function app_private.enqueue_notification(
  p_salon uuid, p_event public.notification_event, p_channel public.notification_channel,
  p_key text, p_language public.lang, p_payload jsonb,
  p_customer uuid default null, p_appointment uuid default null, p_request uuid default null,
  p_conversation uuid default null, p_recipient text default null
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_id uuid;
begin
  insert into public.notifications (salon_id, event, channel, idempotency_key, language, payload,
    customer_id, appointment_id, request_id, conversation_id, recipient)
  values (p_salon, p_event, p_channel, p_key, coalesce(p_language, 'en'), coalesce(p_payload, '{}'),
    p_customer, p_appointment, p_request, p_conversation, p_recipient)
  on conflict (salon_id, idempotency_key) do nothing
  returning id into v_id;
  return v_id; -- null when this notification already existed (idempotent)
end $$;

-- Builds the customer-facing payload for an appointment (names in both languages, UTC times + tz).
create or replace function app_private.appointment_payload(p_appointment uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'appointment_id', a.id,
    'salon_name', s.name,
    'timezone', s.timezone,
    'service_en', sv.name_en,
    'service_ta', coalesce(sv.name_ta, sv.name_en),
    'starts_at', a.starts_at,
    'ends_at', a.ends_at,
    'staff_name', st.display_name,
    'price', a.price_quoted,
    'currency', s.currency,
    'customer_name', c.full_name
  )
  from public.appointments a
  join public.salons s on s.id = a.salon_id
  join public.services sv on sv.id = a.service_id
  join public.customers c on c.id = a.customer_id
  left join public.staff st on st.id = a.staff_id
  where a.id = p_appointment
$$;

-- Sends a customer notification on the channel the request came from.
create or replace function app_private.notify_customer(
  p_request uuid, p_event public.notification_event, p_key_suffix text, p_extra jsonb default '{}'
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  r public.appointment_requests%rowtype;
  v_conv public.conversations%rowtype;
  v_channel public.notification_channel;
  v_recipient text;
begin
  select * into r from public.appointment_requests where id = p_request;
  select * into v_conv from public.conversations where id = r.conversation_id;
  if r.channel = 'WHATSAPP' then
    v_channel := 'WHATSAPP';
    v_recipient := coalesce(v_conv.wa_id, (select ltrim(phone_e164, '+') from public.customers where id = r.customer_id));
  elsif r.channel in ('WEB_CHAT', 'WEB_VOICE') then
    v_channel := 'WEB';
    v_recipient := r.conversation_id::text;
  else
    -- Staff-created: reach the customer on WhatsApp if we have a number.
    v_channel := 'WHATSAPP';
    v_recipient := (select ltrim(phone_e164, '+') from public.customers where id = r.customer_id);
  end if;
  if v_recipient is null then
    return null;
  end if;
  return app_private.enqueue_notification(
    r.salon_id, p_event, v_channel, 'request:' || r.id || ':' || p_key_suffix, r.language,
    app_private.appointment_payload(r.appointment_id) || jsonb_build_object('request_type', r.type) || coalesce(p_extra, '{}'),
    r.customer_id, r.appointment_id, r.id, r.conversation_id, v_recipient);
end $$;

create or replace function app_private.effective_price(p_service uuid, p_on date) returns numeric
language sql stable security definer set search_path = '' as $$
  select case
    when promo_price is not null and (promo_valid_until is null or promo_valid_until >= p_on) then promo_price
    else price end
  from public.services where id = p_service
$$;

-- ---------------------------------------------------------------- availability
-- Returns a staff member who can perform p_service for the whole interval starting at p_start,
-- or null. Considers salon hours, closures, staff shifts, time off, approved appointments and
-- unexpired pending holds (unless p_ignore_holds).
create or replace function app_private.find_free_staff(
  p_salon uuid, p_service uuid, p_start timestamptz,
  p_exclude_appointment uuid default null, p_ignore_holds boolean default false
) returns uuid language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text; v_dur integer; v_end timestamptz; v_ls timestamp; v_le timestamp; v_dow integer;
  v_free uuid[]; v_unassigned_holds integer := 0;
begin
  select s.timezone into v_tz from public.salons s
  where s.id = p_salon and s.is_active and s.deleted_at is null;
  if v_tz is null then return null; end if;

  select duration_minutes into v_dur from public.services
  where id = p_service and salon_id = p_salon and is_active and deleted_at is null;
  if v_dur is null then return null; end if;

  v_end := p_start + make_interval(mins => v_dur);
  v_ls := p_start at time zone v_tz;
  v_le := v_end at time zone v_tz;
  if v_le::date <> v_ls::date then return null; end if;
  v_dow := extract(dow from v_ls)::integer;

  if not exists (
    select 1 from public.salon_working_hours wh
    where wh.salon_id = p_salon and wh.weekday = v_dow
      and wh.opens_at <= v_ls::time and wh.closes_at >= v_le::time
  ) then return null; end if;

  if exists (
    select 1 from public.salon_closures c
    where c.salon_id = p_salon and c.closed_on = v_ls::date
      and (c.starts_at is null or (c.starts_at < v_le::time and c.ends_at > v_ls::time))
  ) then return null; end if;

  select array_agg(st.id order by st.created_at, st.id) into v_free
  from public.staff st
  where st.salon_id = p_salon and st.is_active and st.deleted_at is null
    and (
      not exists (select 1 from public.staff_services ss where ss.service_id = p_service)
      or exists (select 1 from public.staff_services ss where ss.service_id = p_service and ss.staff_id = st.id)
    )
    and (
      not exists (select 1 from public.staff_availability sa where sa.staff_id = st.id)
      or exists (
        select 1 from public.staff_availability sa
        where sa.staff_id = st.id and sa.weekday = v_dow
          and sa.starts_at <= v_ls::time and sa.ends_at >= v_le::time
      )
    )
    and not exists (
      select 1 from public.staff_time_off t
      where t.staff_id = st.id and tstzrange(t.starts_at, t.ends_at) && tstzrange(p_start, v_end)
    )
    and not exists (
      select 1 from public.appointments a
      where a.staff_id = st.id and a.id is distinct from p_exclude_appointment
        and tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(p_start, v_end, '[)')
        and (
          a.status in ('APPROVED', 'COMPLETED', 'RESCHEDULE_REQUESTED')
          or (not p_ignore_holds and a.status = 'PENDING_APPROVAL' and a.hold_expires_at > now())
        )
    );

  if v_free is null then return null; end if;

  if not p_ignore_holds then
    -- Pending requests without an assigned stylist consume pooled capacity while their hold lasts.
    select count(*) into v_unassigned_holds
    from public.appointments a
    where a.salon_id = p_salon and a.staff_id is null and a.id is distinct from p_exclude_appointment
      and a.status = 'PENDING_APPROVAL' and a.hold_expires_at > now()
      and tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(p_start, v_end, '[)');
  end if;

  if cardinality(v_free) <= v_unassigned_holds then return null; end if;
  return v_free[v_unassigned_holds + 1];
end $$;

-- Bookable start times for a service on a salon-local date.
create or replace function public.get_available_slots(p_salon uuid, p_service uuid, p_date date)
returns table (starts_at timestamptz, ends_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text; v_dur integer; v_step integer; v_lead integer; v_horizon integer; v_today date;
begin
  if auth.uid() is not null and not app_private.is_member(p_salon) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  select s.timezone, ss.slot_interval_minutes, ss.min_lead_minutes, ss.booking_horizon_days
    into v_tz, v_step, v_lead, v_horizon
  from public.salons s join public.salon_settings ss on ss.salon_id = s.id
  where s.id = p_salon and s.is_active and s.deleted_at is null;
  if v_tz is null then return; end if;
  select duration_minutes into v_dur from public.services
  where id = p_service and salon_id = p_salon and is_active and deleted_at is null;
  if v_dur is null then return; end if;
  v_today := (now() at time zone v_tz)::date;
  if p_date < v_today or p_date > v_today + v_horizon then return; end if;

  return query
  select c.start_utc, c.start_utc + make_interval(mins => v_dur)
  from (
    select distinct (g.t at time zone v_tz) as start_utc
    from public.salon_working_hours wh
    cross join lateral generate_series(
      p_date + wh.opens_at, p_date + wh.closes_at - make_interval(mins => v_dur), make_interval(mins => v_step)
    ) as g(t)
    where wh.salon_id = p_salon and wh.weekday = extract(dow from p_date)::integer
      and wh.closes_at - wh.opens_at >= make_interval(mins => v_dur)
  ) c
  where c.start_utc >= now() + make_interval(mins => v_lead)
    and app_private.find_free_staff(p_salon, p_service, c.start_utc) is not null
  order by 1;
end $$;

-- Public catalogue for the website assistant (safe fields only).
create or replace function public.get_public_salon(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id, 'name', s.name, 'slug', s.slug, 'timezone', s.timezone, 'currency', s.currency,
    'phone', s.phone, 'address', s.address,
    'default_language', ss.default_language,
    'services', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', sv.id, 'name_en', sv.name_en, 'name_ta', sv.name_ta,
        'description_en', sv.description_en, 'description_ta', sv.description_ta,
        'price', sv.price, 'promo_price',
          case when sv.promo_price is not null and (sv.promo_valid_until is null or sv.promo_valid_until >= current_date)
               then sv.promo_price end,
        'duration_minutes', sv.duration_minutes
      ) order by sv.name_en)
      from public.services sv where sv.salon_id = s.id and sv.is_active and sv.deleted_at is null
    ), '[]'::jsonb),
    'hours', coalesce((
      select jsonb_agg(jsonb_build_object('weekday', wh.weekday, 'opens_at', wh.opens_at, 'closes_at', wh.closes_at)
        order by wh.weekday, wh.opens_at)
      from public.salon_working_hours wh where wh.salon_id = s.id
    ), '[]'::jsonb)
  )
  from public.salons s join public.salon_settings ss on ss.salon_id = s.id
  where s.slug = p_slug and s.is_active and s.deleted_at is null
$$;

-- ---------------------------------------------------------------- AI-side submission (service role only)
-- Creates a PENDING_APPROVAL appointment + request. Never approves anything.
create or replace function public.submit_booking_request(p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_salon uuid := (p ->> 'salon_id')::uuid;
  v_service uuid := (p ->> 'service_id')::uuid;
  v_start timestamptz := (p ->> 'starts_at')::timestamptz;
  v_key text := p ->> 'idempotency_key';
  v_lang public.lang := coalesce((p ->> 'language')::public.lang, 'en');
  v_channel public.channel := (p ->> 'channel')::public.channel;
  v_conv uuid := nullif(p ->> 'conversation_id', '')::uuid;
  v_phone text := p ->> 'phone_e164';
  v_name text := nullif(btrim(p ->> 'customer_name'), '');
  v_existing public.appointment_requests%rowtype;
  v_settings public.salon_settings%rowtype;
  v_tz text; v_dur integer; v_staff uuid; v_customer uuid; v_appt uuid; v_req uuid; v_price numeric;
begin
  if v_salon is null or v_service is null or v_start is null or v_key is null or v_channel is null then
    raise exception 'INVALID_INPUT: salon_id, service_id, starts_at, channel and idempotency_key are required';
  end if;
  if v_phone is null or v_phone !~ '^\+[1-9][0-9]{7,14}$' then
    raise exception 'INVALID_PHONE';
  end if;

  perform app_private.salon_lock(v_salon);

  select * into v_existing from public.appointment_requests where salon_id = v_salon and idempotency_key = v_key;
  if found then
    return jsonb_build_object('request_id', v_existing.id, 'appointment_id', v_existing.appointment_id,
      'status', v_existing.status, 'duplicate', true);
  end if;

  select s.timezone into v_tz from public.salons s where s.id = v_salon and s.is_active and s.deleted_at is null;
  if v_tz is null then raise exception 'SALON_NOT_FOUND'; end if;
  select * into v_settings from public.salon_settings where salon_id = v_salon;
  select duration_minutes into v_dur from public.services
    where id = v_service and salon_id = v_salon and is_active and deleted_at is null;
  if v_dur is null then raise exception 'SERVICE_NOT_FOUND'; end if;

  if v_start < now() + make_interval(mins => v_settings.min_lead_minutes) then
    raise exception 'TOO_SOON';
  end if;
  if (v_start at time zone v_tz)::date > (now() at time zone v_tz)::date + v_settings.booking_horizon_days then
    raise exception 'TOO_FAR_AHEAD';
  end if;

  v_staff := app_private.find_free_staff(v_salon, v_service, v_start);
  if v_staff is null then raise exception 'SLOT_UNAVAILABLE'; end if;

  insert into public.customers (salon_id, full_name, phone_e164, preferred_language, first_channel)
  values (v_salon, v_name, v_phone, v_lang, v_channel)
  on conflict (salon_id, phone_e164) where deleted_at is null do update
    set full_name = coalesce(excluded.full_name, public.customers.full_name),
        preferred_language = excluded.preferred_language
  returning id into v_customer;

  v_price := app_private.effective_price(v_service, (v_start at time zone v_tz)::date);

  insert into public.appointments (salon_id, customer_id, service_id, starts_at, ends_at, status, channel,
    language, price_quoted, hold_expires_at, customer_notes, conversation_id)
  values (v_salon, v_customer, v_service, v_start, v_start + make_interval(mins => v_dur), 'PENDING_APPROVAL',
    v_channel, v_lang, v_price,
    case when v_settings.hold_minutes > 0 then now() + make_interval(mins => v_settings.hold_minutes) end,
    left(p ->> 'notes', 1000), v_conv)
  returning id into v_appt;

  insert into public.appointment_requests (salon_id, type, appointment_id, customer_id, conversation_id, channel,
    language, requested_starts_at, summary, details, idempotency_key)
  values (v_salon, 'NEW_BOOKING', v_appt, v_customer, v_conv, v_channel, v_lang, v_start,
    left(p ->> 'summary', 2000),
    coalesce(p -> 'details', '{}'::jsonb) || jsonb_build_object('suggested_staff_id', v_staff),
    v_key)
  returning id into v_req;

  if v_conv is not null then
    update public.conversations set customer_id = v_customer where id = v_conv and salon_id = v_salon;
  end if;

  perform app_private.enqueue_notification(v_salon, 'APPROVAL_REQUIRED', 'DASHBOARD',
    'request:' || v_req || ':approval_required', v_lang,
    app_private.appointment_payload(v_appt), v_customer, v_appt, v_req, v_conv, null);
  perform app_private.audit(v_salon, 'AI', 'request.submitted', 'appointment_request', v_req,
    jsonb_build_object('type', 'NEW_BOOKING', 'channel', v_channel));

  return jsonb_build_object('request_id', v_req, 'appointment_id', v_appt, 'customer_id', v_customer,
    'status', 'PENDING_APPROVAL', 'price_quoted', v_price, 'starts_at', v_start,
    'ends_at', v_start + make_interval(mins => v_dur), 'duplicate', false);
end $$;

-- Reschedule / cancellation requests from a customer (service role only).
create or replace function public.submit_change_request(p jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_salon uuid := (p ->> 'salon_id')::uuid;
  v_appt_id uuid := (p ->> 'appointment_id')::uuid;
  v_customer uuid := (p ->> 'customer_id')::uuid;
  v_type public.request_type := (p ->> 'type')::public.request_type;
  v_key text := p ->> 'idempotency_key';
  v_new_start timestamptz := nullif(p ->> 'requested_starts_at', '')::timestamptz;
  v_lang public.lang := coalesce((p ->> 'language')::public.lang, 'en');
  v_channel public.channel := (p ->> 'channel')::public.channel;
  v_conv uuid := nullif(p ->> 'conversation_id', '')::uuid;
  a public.appointments%rowtype;
  v_existing public.appointment_requests%rowtype;
  v_req uuid;
begin
  if v_type not in ('RESCHEDULE', 'CANCELLATION') then raise exception 'INVALID_INPUT: type'; end if;
  if v_key is null or v_channel is null then raise exception 'INVALID_INPUT'; end if;

  perform app_private.salon_lock(v_salon);

  select * into v_existing from public.appointment_requests where salon_id = v_salon and idempotency_key = v_key;
  if found then
    return jsonb_build_object('request_id', v_existing.id, 'status', v_existing.status, 'duplicate', true);
  end if;

  select * into a from public.appointments
  where id = v_appt_id and salon_id = v_salon and customer_id = v_customer
  for update;
  if not found then raise exception 'APPOINTMENT_NOT_FOUND'; end if;

  -- Withdrawing a request that was never approved: nothing to confirm, so no approval needed.
  if v_type = 'CANCELLATION' and a.status = 'PENDING_APPROVAL' then
    update public.appointment_requests set status = 'WITHDRAWN', decision_note = 'Withdrawn by customer'
      where appointment_id = a.id and status in ('PENDING_APPROVAL', 'NEEDS_INFO', 'ALTERNATIVE_SUGGESTED');
    update public.appointments set status = 'CANCELLED', hold_expires_at = null where id = a.id;
    perform app_private.audit(v_salon, 'AI', 'request.withdrawn', 'appointment', a.id, '{}');
    return jsonb_build_object('appointment_id', a.id, 'status', 'WITHDRAWN', 'duplicate', false);
  end if;

  if a.status <> 'APPROVED' then raise exception 'APPOINTMENT_NOT_CHANGEABLE'; end if;
  if a.starts_at <= now() then raise exception 'APPOINTMENT_IN_PAST'; end if;

  if v_type = 'RESCHEDULE' then
    if v_new_start is null then raise exception 'INVALID_INPUT: requested_starts_at'; end if;
    if v_new_start < now() then raise exception 'TOO_SOON'; end if;
    if app_private.find_free_staff(v_salon, a.service_id, v_new_start, a.id) is null then
      raise exception 'SLOT_UNAVAILABLE';
    end if;
    -- Keeps the original slot reserved (exclusion constraint) until staff decide.
    update public.appointments set status = 'RESCHEDULE_REQUESTED' where id = a.id;
  end if;

  insert into public.appointment_requests (salon_id, type, appointment_id, customer_id, conversation_id, channel,
    language, requested_starts_at, summary, details, idempotency_key)
  values (v_salon, v_type, a.id, a.customer_id, v_conv, v_channel, v_lang, v_new_start,
    left(p ->> 'summary', 2000), coalesce(p -> 'details', '{}'::jsonb), v_key)
  returning id into v_req;

  perform app_private.enqueue_notification(v_salon, 'APPROVAL_REQUIRED', 'DASHBOARD',
    'request:' || v_req || ':approval_required', v_lang, app_private.appointment_payload(a.id),
    a.customer_id, a.id, v_req, v_conv, null);
  perform app_private.audit(v_salon, 'AI', 'request.submitted', 'appointment_request', v_req,
    jsonb_build_object('type', v_type));
  return jsonb_build_object('request_id', v_req, 'appointment_id', a.id, 'status', 'PENDING_APPROVAL', 'duplicate', false);
end $$;

-- Customer accepts a time proposed by staff: goes back to the approval queue (never auto-approved).
create or replace function public.accept_alternative(p_request uuid, p_conversation uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare r public.appointment_requests%rowtype; a public.appointments%rowtype; v_dur interval; v_hold integer;
begin
  select * into r from public.appointment_requests where id = p_request for update;
  if not found or r.status <> 'ALTERNATIVE_SUGGESTED' or r.conversation_id is distinct from p_conversation then
    raise exception 'REQUEST_NOT_FOUND';
  end if;
  perform app_private.salon_lock(r.salon_id);
  select * into a from public.appointments where id = r.appointment_id for update;
  if app_private.find_free_staff(r.salon_id, a.service_id, r.proposed_starts_at, a.id) is null then
    raise exception 'SLOT_UNAVAILABLE';
  end if;
  if r.type = 'NEW_BOOKING' then
    select hold_minutes into v_hold from public.salon_settings where salon_id = r.salon_id;
    v_dur := a.ends_at - a.starts_at;
    update public.appointments set starts_at = r.proposed_starts_at, ends_at = r.proposed_starts_at + v_dur,
      status = 'PENDING_APPROVAL',
      hold_expires_at = case when v_hold > 0 then now() + make_interval(mins => v_hold) end
    where id = a.id;
  end if;
  update public.appointment_requests
    set status = 'PENDING_APPROVAL', requested_starts_at = r.proposed_starts_at
    where id = r.id;
  insert into public.approval_logs (salon_id, request_id, appointment_id, action, note)
  values (r.salon_id, r.id, r.appointment_id, 'ACCEPT_ALTERNATIVE', 'Customer accepted proposed time');
  perform app_private.enqueue_notification(r.salon_id, 'APPROVAL_REQUIRED', 'DASHBOARD',
    'request:' || r.id || ':approval_required:' || extract(epoch from now())::bigint, r.language,
    app_private.appointment_payload(a.id), r.customer_id, a.id, r.id, r.conversation_id, null);
  return jsonb_build_object('request_id', r.id, 'status', 'PENDING_APPROVAL');
end $$;

-- ---------------------------------------------------------------- staff decisions (authenticated)
create or replace function app_private.require_front_desk(p_salon uuid) returns public.member_role
language plpgsql stable security definer set search_path = '' as $$
declare v_role public.member_role;
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED' using errcode = '42501'; end if;
  if not app_private.has_role(p_salon, '{owner,manager,receptionist}') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  v_role := app_private.member_role_in(p_salon);
  return coalesce(v_role, 'owner'); -- super admins act with owner-level rights
end $$;

create or replace function public.approve_request(p_request uuid, p_staff uuid default null, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r public.appointment_requests%rowtype; a public.appointments%rowtype; v_role public.member_role;
  v_staff uuid; v_dur interval; v_event public.notification_event := 'APPROVED'; v_after public.appointments%rowtype;
begin
  select * into r from public.appointment_requests where id = p_request for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  v_role := app_private.require_front_desk(r.salon_id);
  if r.status not in ('PENDING_APPROVAL', 'NEEDS_INFO') then
    raise exception 'REQUEST_NOT_PENDING: %', r.status;
  end if;
  perform app_private.salon_lock(r.salon_id);
  select * into a from public.appointments where id = r.appointment_id for update;

  if p_staff is not null and not exists (
    select 1 from public.staff where id = p_staff and salon_id = r.salon_id and is_active and deleted_at is null
  ) then raise exception 'STAFF_NOT_FOUND'; end if;

  begin
    if r.type = 'NEW_BOOKING' then
      v_staff := coalesce(p_staff, a.staff_id,
        app_private.find_free_staff(r.salon_id, a.service_id, a.starts_at, a.id, true));
      if v_staff is null then raise exception 'NO_STAFF_AVAILABLE'; end if;
      update public.appointments set status = 'APPROVED', staff_id = v_staff, approved_by = auth.uid(),
        approved_at = now(), hold_expires_at = null
      where id = a.id returning * into v_after;
    elsif r.type = 'RESCHEDULE' then
      v_dur := a.ends_at - a.starts_at;
      v_staff := coalesce(p_staff, a.staff_id);
      update public.appointments set starts_at = r.requested_starts_at, ends_at = r.requested_starts_at + v_dur,
        staff_id = v_staff, status = 'APPROVED', approved_by = auth.uid(), approved_at = now(),
        reminder_enqueued_at = null
      where id = a.id returning * into v_after;
    elsif r.type = 'CANCELLATION' then
      v_event := 'CANCELLED';
      update public.appointments set status = 'CANCELLED' where id = a.id returning * into v_after;
    elsif r.type = 'DISCOUNT' then
      update public.appointments set price_quoted = greatest(0, a.price_quoted - coalesce(r.discount_amount, 0))
      where id = a.id returning * into v_after;
    end if;
  exception when exclusion_violation then
    raise exception 'SLOT_CONFLICT: the stylist already has an approved appointment at this time';
  end;

  update public.appointment_requests set status = 'APPROVED', decided_by = auth.uid(), decided_at = now(),
    decision_note = left(p_note, 1000)
  where id = r.id;

  insert into public.approval_logs (salon_id, request_id, appointment_id, action, actor_user_id, actor_role, note,
    before_state, after_state)
  values (r.salon_id, r.id, a.id, 'APPROVE', auth.uid(), v_role, left(p_note, 2000), to_jsonb(a), to_jsonb(v_after));
  perform app_private.audit(r.salon_id, 'USER', 'request.approved', 'appointment_request', r.id,
    jsonb_build_object('type', r.type, 'staff_id', v_after.staff_id));
  perform app_private.notify_customer(r.id, v_event, 'decided');

  return jsonb_build_object('request_id', r.id, 'appointment_id', a.id, 'appointment_status', v_after.status,
    'staff_id', v_after.staff_id);
end $$;

create or replace function public.reject_request(p_request uuid, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r public.appointment_requests%rowtype; a public.appointments%rowtype; v_role public.member_role;
  v_after public.appointments%rowtype;
begin
  select * into r from public.appointment_requests where id = p_request for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  v_role := app_private.require_front_desk(r.salon_id);
  if r.status not in ('PENDING_APPROVAL', 'NEEDS_INFO', 'ALTERNATIVE_SUGGESTED') then
    raise exception 'REQUEST_NOT_PENDING: %', r.status;
  end if;
  select * into a from public.appointments where id = r.appointment_id for update;

  if r.type = 'NEW_BOOKING' then
    update public.appointments set status = 'REJECTED', hold_expires_at = null where id = a.id returning * into v_after;
  elsif r.type = 'RESCHEDULE' then
    update public.appointments set status = 'APPROVED' where id = a.id returning * into v_after;
  else
    v_after := a;
  end if;

  update public.appointment_requests set status = 'REJECTED', decided_by = auth.uid(), decided_at = now(),
    decision_note = left(p_reason, 1000)
  where id = r.id;
  insert into public.approval_logs (salon_id, request_id, appointment_id, action, actor_user_id, actor_role, note,
    before_state, after_state)
  values (r.salon_id, r.id, a.id, 'REJECT', auth.uid(), v_role, left(p_reason, 2000), to_jsonb(a), to_jsonb(v_after));
  perform app_private.audit(r.salon_id, 'USER', 'request.rejected', 'appointment_request', r.id,
    jsonb_build_object('type', r.type));
  perform app_private.notify_customer(r.id, 'REJECTED', 'decided', jsonb_build_object('reason', p_reason));
  return jsonb_build_object('request_id', r.id, 'appointment_status', v_after.status);
end $$;

create or replace function public.request_more_info(p_request uuid, p_message text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r public.appointment_requests%rowtype; v_role public.member_role; v_log uuid;
begin
  if p_message is null or length(btrim(p_message)) = 0 then raise exception 'INVALID_INPUT: message'; end if;
  select * into r from public.appointment_requests where id = p_request for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  v_role := app_private.require_front_desk(r.salon_id);
  if r.status not in ('PENDING_APPROVAL', 'NEEDS_INFO') then raise exception 'REQUEST_NOT_PENDING: %', r.status; end if;
  update public.appointment_requests set status = 'NEEDS_INFO' where id = r.id;
  insert into public.approval_logs (salon_id, request_id, appointment_id, action, actor_user_id, actor_role, note)
  values (r.salon_id, r.id, r.appointment_id, 'REQUEST_INFO', auth.uid(), v_role, left(p_message, 2000))
  returning id into v_log;
  perform app_private.notify_customer(r.id, 'INFO_REQUESTED', 'info:' || v_log, jsonb_build_object('message', p_message));
  return jsonb_build_object('request_id', r.id, 'status', 'NEEDS_INFO');
end $$;

create or replace function public.suggest_alternative(p_request uuid, p_starts_at timestamptz, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r public.appointment_requests%rowtype; a public.appointments%rowtype; v_role public.member_role; v_log uuid;
begin
  select * into r from public.appointment_requests where id = p_request for update;
  if not found then raise exception 'REQUEST_NOT_FOUND'; end if;
  v_role := app_private.require_front_desk(r.salon_id);
  if r.type not in ('NEW_BOOKING', 'RESCHEDULE') then raise exception 'INVALID_INPUT: request type'; end if;
  if r.status not in ('PENDING_APPROVAL', 'NEEDS_INFO') then raise exception 'REQUEST_NOT_PENDING: %', r.status; end if;
  if p_starts_at <= now() then raise exception 'TOO_SOON'; end if;
  perform app_private.salon_lock(r.salon_id);
  select * into a from public.appointments where id = r.appointment_id;
  if app_private.find_free_staff(r.salon_id, a.service_id, p_starts_at, a.id) is null then
    raise exception 'SLOT_UNAVAILABLE';
  end if;
  update public.appointment_requests set status = 'ALTERNATIVE_SUGGESTED', proposed_starts_at = p_starts_at
  where id = r.id;
  insert into public.approval_logs (salon_id, request_id, appointment_id, action, actor_user_id, actor_role, note,
    after_state)
  values (r.salon_id, r.id, a.id, 'SUGGEST_TIME', auth.uid(), v_role, left(p_note, 2000),
    jsonb_build_object('proposed_starts_at', p_starts_at))
  returning id into v_log;
  perform app_private.notify_customer(r.id, 'ALTERNATIVE_SUGGESTED', 'alt:' || v_log,
    jsonb_build_object('proposed_starts_at', p_starts_at, 'note', p_note));
  return jsonb_build_object('request_id', r.id, 'status', 'ALTERNATIVE_SUGGESTED');
end $$;

create or replace function public.assign_staff(p_appointment uuid, p_staff uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare a public.appointments%rowtype; v_role public.member_role;
begin
  select * into a from public.appointments where id = p_appointment for update;
  if not found then raise exception 'APPOINTMENT_NOT_FOUND'; end if;
  v_role := app_private.require_front_desk(a.salon_id);
  if not exists (select 1 from public.staff where id = p_staff and salon_id = a.salon_id and is_active and deleted_at is null) then
    raise exception 'STAFF_NOT_FOUND';
  end if;
  begin
    update public.appointments set staff_id = p_staff where id = a.id;
  exception when exclusion_violation then
    raise exception 'SLOT_CONFLICT: the stylist already has an approved appointment at this time';
  end;
  insert into public.approval_logs (salon_id, appointment_id, action, actor_user_id, actor_role, before_state, after_state)
  values (a.salon_id, a.id, 'ASSIGN_STAFF', auth.uid(), v_role,
    jsonb_build_object('staff_id', a.staff_id), jsonb_build_object('staff_id', p_staff));
  return jsonb_build_object('appointment_id', a.id, 'staff_id', p_staff);
end $$;

create or replace function public.add_internal_note(p_appointment uuid, p_note text, p_request uuid default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_salon uuid; v_role public.member_role; v_id uuid;
begin
  select salon_id into v_salon from public.appointments where id = p_appointment;
  if v_salon is null then raise exception 'APPOINTMENT_NOT_FOUND'; end if;
  if p_request is not null and not exists (
    select 1 from public.appointment_requests where id = p_request and appointment_id = p_appointment
  ) then raise exception 'REQUEST_NOT_FOUND'; end if;
  v_role := app_private.require_front_desk(v_salon);
  if p_note is null or length(btrim(p_note)) = 0 then raise exception 'INVALID_INPUT: note'; end if;
  insert into public.approval_logs (salon_id, request_id, appointment_id, action, actor_user_id, actor_role, note)
  values (v_salon, p_request, p_appointment, 'NOTE', auth.uid(), v_role, left(p_note, 2000))
  returning id into v_id;
  return v_id;
end $$;

-- Staff-side lifecycle transitions on approved appointments.
create or replace function public.set_appointment_outcome(
  p_appointment uuid, p_outcome text, p_price_final numeric default null, p_reason text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare a public.appointments%rowtype; v_role public.member_role; v_after public.appointments%rowtype;
begin
  select * into a from public.appointments where id = p_appointment for update;
  if not found then raise exception 'APPOINTMENT_NOT_FOUND'; end if;
  v_role := app_private.require_front_desk(a.salon_id);
  if a.status not in ('APPROVED', 'RESCHEDULE_REQUESTED') then
    raise exception 'INVALID_TRANSITION: % -> %', a.status, p_outcome;
  end if;
  if p_outcome = 'COMPLETED' then
    update public.appointments set status = 'COMPLETED', price_final = coalesce(p_price_final, a.price_quoted)
    where id = a.id returning * into v_after;
  elsif p_outcome = 'NO_SHOW' then
    update public.appointments set status = 'NO_SHOW' where id = a.id returning * into v_after;
  elsif p_outcome = 'CANCELLED' then
    update public.appointments set status = 'CANCELLED' where id = a.id returning * into v_after;
    update public.appointment_requests set status = 'WITHDRAWN', decision_note = 'Appointment cancelled by salon'
      where appointment_id = a.id and status in ('PENDING_APPROVAL', 'NEEDS_INFO', 'ALTERNATIVE_SUGGESTED');
  else
    raise exception 'INVALID_INPUT: outcome';
  end if;
  insert into public.approval_logs (salon_id, appointment_id, action, actor_user_id, actor_role, note, before_state, after_state)
  values (a.salon_id, a.id, case p_outcome when 'COMPLETED' then 'COMPLETE' when 'NO_SHOW' then 'NO_SHOW' else 'CANCEL' end,
    auth.uid(), v_role, left(p_reason, 2000), to_jsonb(a), to_jsonb(v_after));
  perform app_private.audit(a.salon_id, 'USER', 'appointment.' || lower(p_outcome), 'appointment', a.id, '{}');

  if p_outcome = 'CANCELLED' then
    perform app_private.enqueue_notification(a.salon_id, 'CANCELLED',
      case when c.channel = 'WHATSAPP' or a.channel in ('WHATSAPP', 'STAFF') then 'WHATSAPP'::public.notification_channel
           else 'WEB'::public.notification_channel end,
      'appt:' || a.id || ':cancelled_by_salon', a.language,
      app_private.appointment_payload(a.id) || jsonb_build_object('reason', p_reason),
      a.customer_id, a.id, null, a.conversation_id,
      case when a.channel in ('WEB_CHAT', 'WEB_VOICE') then a.conversation_id::text
           else coalesce(c.wa_id, ltrim(cu.phone_e164, '+')) end)
    from public.customers cu left join public.conversations c on c.id = a.conversation_id
    where cu.id = a.customer_id;
  end if;
  return jsonb_build_object('appointment_id', a.id, 'status', v_after.status);
end $$;

-- Staff creates an appointment for a walk-in / phone customer. Still enters the approval queue
-- so the same audit trail applies; front desk can approve it immediately.
create or replace function public.staff_create_request(
  p_salon uuid, p_service uuid, p_starts_at timestamptz, p_customer_name text, p_phone_e164 text,
  p_language public.lang default 'en', p_notes text default null
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  perform app_private.require_front_desk(p_salon);
  return public.submit_booking_request(jsonb_build_object(
    'salon_id', p_salon, 'service_id', p_service, 'starts_at', p_starts_at, 'customer_name', p_customer_name,
    'phone_e164', p_phone_e164, 'language', p_language, 'channel', 'STAFF', 'notes', p_notes,
    'idempotency_key', 'staff:' || auth.uid() || ':' || gen_random_uuid(),
    'summary', 'Created by staff'));
end $$;

-- ---------------------------------------------------------------- conversations (staff)
create or replace function public.staff_send_message(p_conversation uuid, p_text text)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare c public.conversations%rowtype; v_msg uuid;
begin
  select * into c from public.conversations where id = p_conversation;
  if not found then raise exception 'CONVERSATION_NOT_FOUND'; end if;
  perform app_private.require_front_desk(c.salon_id);
  if p_text is null or length(btrim(p_text)) = 0 or length(p_text) > 4000 then raise exception 'INVALID_INPUT: text'; end if;
  insert into public.conversation_messages (salon_id, conversation_id, direction, sender, content, language, sent_by)
  values (c.salon_id, c.id, 'OUT', 'STAFF', p_text, c.language, auth.uid())
  returning id into v_msg;
  update public.conversations set last_message_at = now() where id = c.id;
  if c.channel = 'WHATSAPP' and c.wa_id is not null then
    perform app_private.enqueue_notification(c.salon_id, 'STAFF_MESSAGE', 'WHATSAPP', 'msg:' || v_msg,
      coalesce(c.language, 'en'), jsonb_build_object('text', p_text, 'message_id', v_msg),
      c.customer_id, null, null, c.id, c.wa_id);
  end if;
  -- Web chat reads the message directly from the conversation; nothing else to send.
  return v_msg;
end $$;

create or replace function public.set_conversation_mode(p_conversation uuid, p_mode public.conversation_mode)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare c public.conversations%rowtype;
begin
  select * into c from public.conversations where id = p_conversation;
  if not found then raise exception 'CONVERSATION_NOT_FOUND'; end if;
  perform app_private.require_front_desk(c.salon_id);
  update public.conversations set mode = p_mode,
    handoff_reason = case when p_mode = 'AI' then null else handoff_reason end
  where id = c.id;
  perform app_private.audit(c.salon_id, 'USER', 'conversation.mode.' || lower(p_mode::text), 'conversation', c.id, '{}');
end $$;

-- Called by the AI engine (service role) when a customer asks for a person.
create or replace function public.request_handoff(p_conversation uuid, p_reason text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare c public.conversations%rowtype;
begin
  select * into c from public.conversations where id = p_conversation for update;
  if not found then raise exception 'CONVERSATION_NOT_FOUND'; end if;
  if c.mode = 'HUMAN' then return; end if;
  update public.conversations set mode = 'HUMAN', handoff_reason = left(p_reason, 500), handoff_at = now()
  where id = c.id;
  perform app_private.enqueue_notification(c.salon_id, 'HANDOFF_REQUIRED', 'DASHBOARD',
    'conv:' || c.id || ':handoff:' || extract(epoch from now())::bigint, coalesce(c.language, 'en'),
    jsonb_build_object('reason', p_reason, 'channel', c.channel), c.customer_id, null, null, c.id, null);
  perform app_private.audit(c.salon_id, 'AI', 'conversation.handoff', 'conversation', c.id,
    jsonb_build_object('reason', p_reason));
end $$;

-- ---------------------------------------------------------------- onboarding & membership
-- Super admin issues a single-use onboarding code; only its hash is stored.
create or replace function public.create_salon_invite(p_note text default null) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare v_code text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  if not app_private.is_super_admin() then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  insert into public.salon_invites (code_hash, note, created_by)
  values (encode(sha256(convert_to(v_code, 'UTF8')), 'hex'), p_note, auth.uid());
  return v_code;
end $$;

create or replace function public.onboard_salon(
  p_code text, p_salon_name text, p_slug text, p_timezone text default 'Asia/Kolkata',
  p_phone text default null, p_owner_name text default null
) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_invite public.salon_invites%rowtype; v_salon uuid; d integer;
begin
  if auth.uid() is null then raise exception 'NOT_AUTHENTICATED' using errcode = '42501'; end if;
  select * into v_invite from public.salon_invites
  where code_hash = encode(sha256(convert_to(coalesce(p_code, ''), 'UTF8')), 'hex')
  for update;
  if not found or v_invite.used_at is not null or v_invite.expires_at < now() then
    raise exception 'INVALID_INVITE' using errcode = '42501';
  end if;
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = p_timezone) then
    raise exception 'INVALID_TIMEZONE';
  end if;

  insert into public.salons (name, slug, timezone, phone) values (btrim(p_salon_name), lower(p_slug), p_timezone, p_phone)
  returning id into v_salon;
  insert into public.salon_settings (salon_id) values (v_salon);
  insert into public.subscriptions (salon_id) values (v_salon);
  insert into public.salon_members (salon_id, user_id, role) values (v_salon, auth.uid(), 'owner');
  insert into public.user_profiles (id, full_name) values (auth.uid(), p_owner_name)
    on conflict (id) do update set full_name = coalesce(excluded.full_name, public.user_profiles.full_name);
  -- Sensible default hours (Mon-Sat 09:00-20:00); the owner edits them in Availability.
  for d in 1..6 loop
    insert into public.salon_working_hours (salon_id, weekday, opens_at, closes_at) values (v_salon, d, '09:00', '20:00');
  end loop;
  update public.salon_invites set used_at = now(), used_by = auth.uid(), salon_id = v_salon where id = v_invite.id;
  perform app_private.audit(v_salon, 'USER', 'salon.onboarded', 'salon', v_salon, '{}');
  return v_salon;
end $$;

-- Adds an existing account (they sign up first) to a salon.
create or replace function public.add_salon_member(p_salon uuid, p_email text, p_role public.member_role)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_user uuid; v_id uuid; v_my public.member_role;
begin
  if not app_private.has_role(p_salon, '{owner,manager}') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  v_my := coalesce(app_private.member_role_in(p_salon), 'owner');
  if v_my = 'manager' and p_role in ('owner', 'manager') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  select id into v_user from auth.users where lower(email) = lower(btrim(p_email));
  if v_user is null then raise exception 'USER_NOT_FOUND: ask them to create an account first'; end if;
  insert into public.salon_members (salon_id, user_id, role) values (p_salon, v_user, p_role)
  on conflict (salon_id, user_id) do update set role = excluded.role, is_active = true
  returning id into v_id;
  perform app_private.audit(p_salon, 'USER', 'member.added', 'salon_member', v_id, jsonb_build_object('role', p_role));
  return v_id;
end $$;

create or replace function public.update_salon_member(p_member uuid, p_role public.member_role, p_active boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare m public.salon_members%rowtype; v_my public.member_role;
begin
  select * into m from public.salon_members where id = p_member for update;
  if not found then raise exception 'MEMBER_NOT_FOUND'; end if;
  if not app_private.has_role(m.salon_id, '{owner,manager}') then raise exception 'FORBIDDEN' using errcode = '42501'; end if;
  v_my := coalesce(app_private.member_role_in(m.salon_id), 'owner');
  if v_my = 'manager' and (m.role in ('owner', 'manager') or p_role in ('owner', 'manager')) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if m.role = 'owner' and (p_role <> 'owner' or not p_active) and (
    select count(*) from public.salon_members where salon_id = m.salon_id and role = 'owner' and is_active
  ) <= 1 then raise exception 'LAST_OWNER'; end if;
  update public.salon_members set role = p_role, is_active = p_active where id = m.id;
  perform app_private.audit(m.salon_id, 'USER', 'member.updated', 'salon_member', m.id,
    jsonb_build_object('role', p_role, 'active', p_active));
end $$;

-- Salon list for the signed-in user (drives the dashboard tenant switcher).
create or replace function public.my_salons() returns table (salon_id uuid, name text, slug text, timezone text, role public.member_role)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name, s.slug, s.timezone, m.role
  from public.salon_members m join public.salons s on s.id = m.salon_id
  where m.user_id = auth.uid() and m.is_active and s.deleted_at is null
  order by s.name
$$;

-- ---------------------------------------------------------------- notifications outbox (service role)
create or replace function public.claim_notifications(p_limit integer default 20)
returns setof public.notifications language plpgsql volatile security definer set search_path = '' as $$
begin
  return query
  update public.notifications n set status = 'SENDING', attempts = n.attempts + 1
  where n.id in (
    select id from public.notifications
    where status = 'PENDING' and next_attempt_at <= now() and channel in ('WHATSAPP', 'WEB')
    order by next_attempt_at
    limit greatest(1, least(p_limit, 100))
    for update skip locked
  )
  returning n.*;
end $$;

create or replace function public.complete_notification(
  p_id uuid, p_success boolean, p_provider_id text default null, p_error text default null, p_retryable boolean default true
) returns void language plpgsql volatile security definer set search_path = '' as $$
declare n public.notifications%rowtype;
begin
  select * into n from public.notifications where id = p_id for update;
  if not found or n.status <> 'SENDING' then return; end if;
  if p_success then
    update public.notifications set status = 'SENT', sent_at = now(), provider_message_id = p_provider_id, last_error = null
    where id = p_id;
  elsif p_retryable and n.attempts < 5 then
    update public.notifications set status = 'PENDING', last_error = left(p_error, 1000),
      next_attempt_at = now() + make_interval(mins => (2 ^ n.attempts)::integer)
    where id = p_id;
  else
    update public.notifications set status = 'FAILED', last_error = left(p_error, 1000) where id = p_id;
    perform app_private.audit(n.salon_id, 'SYSTEM', 'notification.failed', 'notification', n.id,
      jsonb_build_object('error', left(p_error, 500), 'event', n.event));
  end if;
end $$;

-- Housekeeping run every few minutes by the dispatcher.
create or replace function public.run_housekeeping() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_reminders integer := 0; v_expired integer := 0; v_stuck integer := 0; a record;
begin
  -- Reminders for approved appointments inside the reminder window.
  for a in
    select ap.id, ap.salon_id from public.appointments ap
    join public.salon_settings ss on ss.salon_id = ap.salon_id
    where ap.status = 'APPROVED' and ap.reminder_enqueued_at is null
      and ap.starts_at > now() and ap.starts_at <= now() + make_interval(hours => ss.reminder_hours_before)
    for update of ap skip locked
  loop
    perform app_private.enqueue_notification(ap.salon_id, 'REMINDER',
        case when ap.channel in ('WEB_CHAT', 'WEB_VOICE') then 'WEB'::public.notification_channel else 'WHATSAPP' end,
        'appt:' || ap.id || ':reminder:' || ap.starts_at::text, ap.language,
        app_private.appointment_payload(ap.id), ap.customer_id, ap.id, null, ap.conversation_id,
        case when ap.channel in ('WEB_CHAT', 'WEB_VOICE') then ap.conversation_id::text
             else coalesce(cv.wa_id, ltrim(cu.phone_e164, '+')) end)
    from public.appointments ap
    join public.customers cu on cu.id = ap.customer_id
    left join public.conversations cv on cv.id = ap.conversation_id
    where ap.id = a.id;
    update public.appointments set reminder_enqueued_at = now() where id = a.id;
    v_reminders := v_reminders + 1;
  end loop;

  -- Requests whose time has passed without a decision.
  with expired as (
    update public.appointment_requests r set status = 'EXPIRED', decision_note = 'Expired without a decision'
    from public.appointments ap
    where ap.id = r.appointment_id and r.status in ('PENDING_APPROVAL', 'NEEDS_INFO', 'ALTERNATIVE_SUGGESTED')
      and coalesce(r.requested_starts_at, ap.starts_at) < now()
    returning r.appointment_id, r.type
  )
  update public.appointments ap set status = case when e.type = 'NEW_BOOKING' then 'REJECTED'::public.appointment_status
                                                 when e.type = 'RESCHEDULE' then 'APPROVED'::public.appointment_status
                                                 else ap.status end,
         hold_expires_at = null
  from expired e where ap.id = e.appointment_id;
  get diagnostics v_expired = row_count;

  -- A send that crashed mid-flight is not retried blindly (could duplicate); flag it for review.
  update public.notifications set status = 'FAILED', last_error = 'Delivery state unknown (worker interrupted); verify before resending'
  where status = 'SENDING' and updated_at < now() - interval '10 minutes';
  get diagnostics v_stuck = row_count;

  return jsonb_build_object('reminders', v_reminders, 'expired', v_expired, 'stuck_notifications', v_stuck);
end $$;

-- ---------------------------------------------------------------- analytics
create or replace function public.analytics_summary(p_salon uuid, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v jsonb; v_tz text;
begin
  if not app_private.has_role(p_salon, '{owner,manager,receptionist}') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  select timezone into v_tz from public.salons where id = p_salon;
  with
  appts as (select * from public.appointments where salon_id = p_salon and starts_at >= p_from and starts_at < p_to),
  reqs as (select * from public.appointment_requests where salon_id = p_salon and created_at >= p_from and created_at < p_to),
  convs as (select * from public.conversations where salon_id = p_salon and created_at >= p_from and created_at < p_to),
  decided as (select * from reqs where type = 'NEW_BOOKING' and status in ('APPROVED', 'REJECTED'))
  select jsonb_build_object(
    'appointments_total', (select count(*) from appts where status not in ('REJECTED', 'REQUESTED')),
    'appointments_by_status', coalesce((select jsonb_object_agg(status, c) from (select status, count(*) c from appts group by status) x), '{}'),
    'pending_approvals', (select count(*) from public.appointment_requests where salon_id = p_salon and status in ('PENDING_APPROVAL', 'NEEDS_INFO')),
    'requests_total', (select count(*) from reqs),
    'approval_rate', (select case when count(*) = 0 then null else round(count(*) filter (where status = 'APPROVED')::numeric / count(*), 4) end from decided),
    'rejection_rate', (select case when count(*) = 0 then null else round(count(*) filter (where status = 'REJECTED')::numeric / count(*), 4) end from decided),
    'cancellation_rate', (select case when count(*) filter (where status in ('APPROVED', 'COMPLETED', 'CANCELLED', 'NO_SHOW')) = 0 then null
        else round(count(*) filter (where status = 'CANCELLED')::numeric / count(*) filter (where status in ('APPROVED', 'COMPLETED', 'CANCELLED', 'NO_SHOW')), 4) end from appts),
    'revenue_actual', (select coalesce(sum(price_final), 0) from appts where status = 'COMPLETED'),
    'revenue_estimated', (select coalesce(sum(price_quoted), 0) from appts where status in ('APPROVED', 'RESCHEDULE_REQUESTED')),
    'popular_services', coalesce((select jsonb_agg(x order by x.count desc) from (
        select sv.name_en, sv.name_ta, count(*) as count from appts a join public.services sv on sv.id = a.service_id
        where a.status in ('APPROVED', 'COMPLETED', 'RESCHEDULE_REQUESTED') group by sv.name_en, sv.name_ta order by count(*) desc limit 5) x), '[]'),
    'new_customers', (select count(*) from public.customers where salon_id = p_salon and deleted_at is null and created_at >= p_from and created_at < p_to),
    'total_customers', (select count(*) from public.customers where salon_id = p_salon and deleted_at is null),
    'repeat_customers', (select count(*) from (
        select a.customer_id from public.appointments a where a.salon_id = p_salon and a.status in ('APPROVED', 'COMPLETED')
          and a.customer_id in (select customer_id from appts)
        group by a.customer_id having count(*) > 1) x),
    'conversations_total', (select count(*) from convs),
    'conversations_by_language', coalesce((select jsonb_object_agg(coalesce(language::text, 'unknown'), c) from (select language, count(*) c from convs group by language) x), '{}'),
    'conversations_by_channel', coalesce((select jsonb_object_agg(channel, c) from (select channel, count(*) c from convs group by channel) x), '{}'),
    'leads_by_channel', coalesce((select jsonb_object_agg(channel, c) from (select channel, count(*) c from reqs where type = 'NEW_BOOKING' group by channel) x), '{}'),
    'handoff_rate', (select case when count(*) = 0 then null else round(count(*) filter (where handoff_at is not null)::numeric / count(*), 4) end from convs),
    'daily', coalesce((select jsonb_agg(x order by x.day) from (
        select (starts_at at time zone v_tz)::date as day, count(*) filter (where status in ('APPROVED', 'COMPLETED', 'RESCHEDULE_REQUESTED')) as booked,
               coalesce(sum(price_final) filter (where status = 'COMPLETED'), 0) as revenue_actual
        from appts group by 1) x), '[]')
  ) into v;
  return v;
end $$;

-- ---------------------------------------------------------------- privacy
create or replace function public.export_customer_data(p_customer uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare c public.customers%rowtype;
begin
  select * into c from public.customers where id = p_customer;
  if not found or not app_private.has_role(c.salon_id, '{owner,manager}') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'exported_at', now(),
    'customer', to_jsonb(c),
    'appointments', coalesce((select jsonb_agg(to_jsonb(a) order by a.starts_at) from public.appointments a where a.customer_id = c.id), '[]'),
    'requests', coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at) from public.appointment_requests r where r.customer_id = c.id), '[]'),
    'consents', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at) from public.consent_records x where x.customer_id = c.id), '[]'),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('at', m.created_at, 'direction', m.direction, 'sender', m.sender, 'content', m.content) order by m.created_at)
       from public.conversation_messages m join public.conversations cv on cv.id = m.conversation_id where cv.customer_id = c.id), '[]')
  );
end $$;

-- Erasure: personal data is removed; appointment rows are kept (anonymised) for accounting.
create or replace function public.erase_customer(p_customer uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare c public.customers%rowtype;
begin
  select * into c from public.customers where id = p_customer for update;
  if not found or not app_private.has_role(c.salon_id, '{owner,manager}') then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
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
  perform app_private.audit(c.salon_id, 'USER', 'customer.erased', 'customer', c.id, '{}');
end $$;

-- ---------------------------------------------------------------- execute privileges
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.get_public_salon(text) to anon, authenticated, service_role;
grant execute on function
  public.get_available_slots(uuid, uuid, date),
  public.approve_request(uuid, uuid, text),
  public.reject_request(uuid, text),
  public.request_more_info(uuid, text),
  public.suggest_alternative(uuid, timestamptz, text),
  public.assign_staff(uuid, uuid),
  public.add_internal_note(uuid, text, uuid),
  public.set_appointment_outcome(uuid, text, numeric, text),
  public.staff_create_request(uuid, uuid, timestamptz, text, text, public.lang, text),
  public.staff_send_message(uuid, text),
  public.set_conversation_mode(uuid, public.conversation_mode),
  public.create_salon_invite(text),
  public.onboard_salon(text, text, text, text, text, text),
  public.add_salon_member(uuid, text, public.member_role),
  public.update_salon_member(uuid, public.member_role, boolean),
  public.my_salons(),
  public.analytics_summary(uuid, timestamptz, timestamptz),
  public.export_customer_data(uuid),
  public.erase_customer(uuid)
  to authenticated;
grant execute on all functions in schema public to service_role;
-- Future functions are not executable by anon/authenticated unless granted explicitly.
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
