-- VAANI core schema
-- All timestamps are timestamptz (stored UTC). Wall-clock values (working hours) are `time`
-- interpreted in the salon's IANA time zone (salons.timezone).
-- Every salon-owned table carries salon_id.

create extension if not exists btree_gist with schema extensions;

create schema if not exists app_private;
revoke all on schema app_private from public;

-- ---------------------------------------------------------------- enums
create type public.member_role as enum ('owner', 'manager', 'receptionist', 'staff');
create type public.lang as enum ('ta', 'en');
create type public.channel as enum ('WEB_CHAT', 'WEB_VOICE', 'WHATSAPP', 'STAFF');
create type public.appointment_status as enum (
  'REQUESTED', 'PENDING_APPROVAL', 'APPROVED', 'COMPLETED',
  'REJECTED', 'CANCELLED', 'RESCHEDULE_REQUESTED', 'NO_SHOW'
);
create type public.request_type as enum ('NEW_BOOKING', 'RESCHEDULE', 'CANCELLATION', 'DISCOUNT');
create type public.request_status as enum (
  'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'NEEDS_INFO', 'ALTERNATIVE_SUGGESTED', 'EXPIRED', 'WITHDRAWN'
);
create type public.conversation_mode as enum ('AI', 'HUMAN');
create type public.notification_status as enum ('PENDING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED');
create type public.notification_channel as enum ('WHATSAPP', 'WEB', 'DASHBOARD', 'EMAIL', 'SMS');
create type public.notification_event as enum (
  'REQUEST_RECEIVED', 'APPROVAL_REQUIRED', 'APPROVED', 'REJECTED', 'ALTERNATIVE_SUGGESTED',
  'INFO_REQUESTED', 'REMINDER', 'CANCELLED', 'HANDOFF_REQUIRED', 'STAFF_MESSAGE'
);

-- ---------------------------------------------------------------- helpers
create or replace function app_private.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------- tenancy
create table public.salons (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 2 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  timezone text not null default 'Asia/Kolkata',
  currency char(3) not null default 'INR',
  phone text,
  address text,
  -- Meta phone_number_id that receives this salon's WhatsApp traffic (routes inbound webhooks)
  whatsapp_phone_number_id text unique,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create trigger salons_touch before update on public.salons
  for each row execute function app_private.touch_updated_at();

create table public.salon_settings (
  salon_id uuid primary key references public.salons(id) on delete cascade,
  hold_minutes integer not null default 30 check (hold_minutes between 0 and 1440),
  slot_interval_minutes integer not null default 15 check (slot_interval_minutes in (5, 10, 15, 20, 30, 60)),
  booking_horizon_days integer not null default 30 check (booking_horizon_days between 1 and 365),
  min_lead_minutes integer not null default 60 check (min_lead_minutes between 0 and 10080),
  reminder_hours_before integer not null default 24 check (reminder_hours_before between 1 and 168),
  default_language public.lang not null default 'ta',
  ai_enabled boolean not null default true,
  -- Salon-specific instructions appended to the platform system prompt (never shown to customers)
  ai_instructions text check (length(ai_instructions) <= 4000),
  -- Meta-approved template names keyed by notification_event, e.g. {"APPROVED": "booking_approved"}
  whatsapp_templates jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
create trigger salon_settings_touch before update on public.salon_settings
  for each row execute function app_private.touch_updated_at();

create table public.user_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text check (length(full_name) <= 120),
  phone text,
  preferred_language public.lang not null default 'en',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger user_profiles_touch before update on public.user_profiles
  for each row execute function app_private.touch_updated_at();

create table public.salon_members (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (salon_id, user_id)
);
create index salon_members_user_idx on public.salon_members (user_id) where is_active;

-- Platform operators. Not derived from user metadata; rows are written only with the service role.
create table public.super_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- One-time onboarding codes issued by a super admin. Only the SHA-256 hash is stored.
create table public.salon_invites (
  id uuid primary key default gen_random_uuid(),
  code_hash text not null unique,
  note text,
  created_by uuid references auth.users(id) on delete set null,
  expires_at timestamptz not null default now() + interval '14 days',
  used_at timestamptz,
  used_by uuid references auth.users(id) on delete set null,
  salon_id uuid references public.salons(id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null unique references public.salons(id) on delete cascade,
  plan text not null default 'trial' check (plan in ('trial', 'starter', 'pro')),
  status text not null default 'active' check (status in ('active', 'past_due', 'cancelled')),
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger subscriptions_touch before update on public.subscriptions
  for each row execute function app_private.touch_updated_at();

-- ---------------------------------------------------------------- catalogue & staff
create table public.service_categories (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  name_en text not null check (length(btrim(name_en)) between 1 and 80),
  name_ta text check (length(name_ta) <= 80),
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (salon_id, id)
);
create unique index service_categories_name_uq on public.service_categories (salon_id, lower(name_en)) where deleted_at is null;

create table public.services (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  category_id uuid,
  name_en text not null check (length(btrim(name_en)) between 1 and 120),
  name_ta text check (length(name_ta) <= 120),
  description_en text check (length(description_en) <= 1000),
  description_ta text check (length(description_ta) <= 1000),
  -- Extra phrases customers use (Tanglish, slang) to help match intent: {"mudi vettu","hair cut"}
  aliases text[] not null default '{}',
  price numeric(10, 2) not null check (price >= 0),
  promo_price numeric(10, 2) check (promo_price >= 0),
  promo_valid_until date,
  duration_minutes integer not null check (duration_minutes between 5 and 600),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (salon_id, id),
  constraint services_promo_lt_price check (promo_price is null or promo_price < price),
  constraint services_category_fk foreign key (salon_id, category_id)
    references public.service_categories (salon_id, id)
);
create unique index services_name_uq on public.services (salon_id, lower(name_en)) where deleted_at is null;
create index services_salon_active_idx on public.services (salon_id) where is_active and deleted_at is null;
create trigger services_touch before update on public.services
  for each row execute function app_private.touch_updated_at();

create table public.staff (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  display_name text not null check (length(btrim(display_name)) between 1 and 80),
  phone text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (salon_id, id)
);
create index staff_salon_idx on public.staff (salon_id) where is_active and deleted_at is null;
create trigger staff_touch before update on public.staff
  for each row execute function app_private.touch_updated_at();

-- If a service has no rows here, any active staff member may perform it.
create table public.staff_services (
  salon_id uuid not null references public.salons(id) on delete cascade,
  staff_id uuid not null,
  service_id uuid not null,
  primary key (staff_id, service_id),
  foreign key (salon_id, staff_id) references public.staff (salon_id, id) on delete cascade,
  foreign key (salon_id, service_id) references public.services (salon_id, id) on delete cascade
);
create index staff_services_service_idx on public.staff_services (service_id);

-- Opening hours. Several intervals per weekday model breaks (e.g. 09:00-13:00, 14:00-20:00).
create table public.salon_working_hours (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  weekday smallint not null check (weekday between 0 and 6), -- 0 = Sunday
  opens_at time not null,
  closes_at time not null,
  check (closes_at > opens_at),
  unique (salon_id, weekday, opens_at)
);

-- Holidays / closures in salon-local dates. Null times = closed the whole day.
create table public.salon_closures (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  closed_on date not null,
  starts_at time,
  ends_at time,
  reason text check (length(reason) <= 200),
  created_at timestamptz not null default now(),
  check ((starts_at is null and ends_at is null) or (starts_at is not null and ends_at > starts_at))
);
create index salon_closures_idx on public.salon_closures (salon_id, closed_on);

-- Weekly staff shifts. A staff member with no rows follows the salon's opening hours.
create table public.staff_availability (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  staff_id uuid not null,
  weekday smallint not null check (weekday between 0 and 6),
  starts_at time not null,
  ends_at time not null,
  check (ends_at > starts_at),
  foreign key (salon_id, staff_id) references public.staff (salon_id, id) on delete cascade
);
create index staff_availability_idx on public.staff_availability (staff_id, weekday);

create table public.staff_time_off (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  staff_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  reason text check (length(reason) <= 200),
  check (ends_at > starts_at),
  foreign key (salon_id, staff_id) references public.staff (salon_id, id) on delete cascade
);
create index staff_time_off_idx on public.staff_time_off using gist (staff_id, tstzrange(starts_at, ends_at));

-- ---------------------------------------------------------------- customers
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  full_name text check (length(full_name) <= 120),
  phone_e164 text check (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  preferred_language public.lang,
  notes text check (length(notes) <= 2000),
  first_channel public.channel,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  unique (salon_id, id)
);
create unique index customers_phone_uq on public.customers (salon_id, phone_e164) where deleted_at is null;
create index customers_name_idx on public.customers (salon_id, lower(full_name));
create trigger customers_touch before update on public.customers
  for each row execute function app_private.touch_updated_at();

-- ---------------------------------------------------------------- conversations
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  customer_id uuid,
  channel public.channel not null,
  language public.lang,
  mode public.conversation_mode not null default 'AI',
  handoff_reason text,
  handoff_at timestamptz,
  -- Web chat: SHA-256 of the bearer token held by the visitor's browser
  session_token_hash text unique,
  -- WhatsApp: the customer's wa_id
  wa_id text,
  -- Draft booking state kept by the conversation engine (validated server-side)
  state jsonb not null default '{}'::jsonb,
  summary text,
  last_message_at timestamptz not null default now(),
  last_inbound_at timestamptz,
  created_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (salon_id, id),
  foreign key (salon_id, customer_id) references public.customers (salon_id, id)
);
create unique index conversations_wa_open_uq on public.conversations (salon_id, wa_id) where wa_id is not null and closed_at is null;
create index conversations_recent_idx on public.conversations (salon_id, last_message_at desc);

create table public.conversation_messages (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  conversation_id uuid not null,
  direction text not null check (direction in ('IN', 'OUT')),
  sender text not null check (sender in ('CUSTOMER', 'AI', 'STAFF', 'SYSTEM')),
  content text not null check (length(content) <= 8000),
  language public.lang,
  modality text not null default 'TEXT' check (modality in ('TEXT', 'VOICE')),
  media_path text,
  intent text,
  extraction jsonb,
  sent_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (salon_id, conversation_id) references public.conversations (salon_id, id) on delete cascade
);
create index conversation_messages_conv_idx on public.conversation_messages (conversation_id, created_at);

create table public.consent_records (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  customer_id uuid,
  conversation_id uuid,
  consent_type text not null check (consent_type in ('VOICE_PROCESSING', 'DATA_PROCESSING', 'WHATSAPP_MESSAGING')),
  granted boolean not null,
  channel public.channel not null,
  notice_version text not null,
  created_at timestamptz not null default now(),
  foreign key (salon_id, customer_id) references public.customers (salon_id, id),
  foreign key (salon_id, conversation_id) references public.conversations (salon_id, id) on delete cascade
);
create index consent_records_customer_idx on public.consent_records (customer_id);

-- ---------------------------------------------------------------- appointments
create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  customer_id uuid not null,
  service_id uuid not null,
  staff_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status public.appointment_status not null default 'PENDING_APPROVAL',
  channel public.channel not null,
  language public.lang not null default 'en',
  -- Catalogue price at request time (an estimate until completed)
  price_quoted numeric(10, 2) not null check (price_quoted >= 0),
  -- Actual amount charged; set when the appointment is completed
  price_final numeric(10, 2) check (price_final >= 0),
  -- A pending request blocks capacity only until this instant
  hold_expires_at timestamptz,
  customer_notes text check (length(customer_notes) <= 1000),
  conversation_id uuid,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  reminder_enqueued_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  unique (salon_id, id),
  foreign key (salon_id, customer_id) references public.customers (salon_id, id),
  foreign key (salon_id, service_id) references public.services (salon_id, id),
  foreign key (salon_id, staff_id) references public.staff (salon_id, id),
  foreign key (salon_id, conversation_id) references public.conversations (salon_id, id) on delete set null (conversation_id),
  -- Hard guarantee against double booking a staff member, enforced inside the database.
  constraint appointments_no_staff_overlap exclude using gist (
    staff_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  ) where (staff_id is not null and status in ('APPROVED', 'COMPLETED', 'RESCHEDULE_REQUESTED'))
);
create index appointments_salon_time_idx on public.appointments (salon_id, starts_at);
create index appointments_salon_status_idx on public.appointments (salon_id, status);
create index appointments_customer_idx on public.appointments (customer_id, starts_at desc);
create trigger appointments_touch before update on public.appointments
  for each row execute function app_private.touch_updated_at();

create table public.appointment_requests (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  type public.request_type not null,
  status public.request_status not null default 'PENDING_APPROVAL',
  appointment_id uuid not null,
  customer_id uuid not null,
  conversation_id uuid,
  channel public.channel not null,
  language public.lang not null,
  requested_starts_at timestamptz,
  proposed_starts_at timestamptz,
  discount_amount numeric(10, 2) check (discount_amount >= 0),
  summary text check (length(summary) <= 2000),
  details jsonb not null default '{}'::jsonb,
  -- Prevents the same AI turn (or webhook retry) from creating duplicate requests
  idempotency_key text not null,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text check (length(decision_note) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (salon_id, idempotency_key),
  unique (salon_id, id),
  foreign key (salon_id, appointment_id) references public.appointments (salon_id, id) on delete cascade,
  foreign key (salon_id, customer_id) references public.customers (salon_id, id),
  foreign key (salon_id, conversation_id) references public.conversations (salon_id, id) on delete set null (conversation_id)
);
create unique index appointment_requests_one_open_uq on public.appointment_requests (appointment_id)
  where status in ('PENDING_APPROVAL', 'NEEDS_INFO', 'ALTERNATIVE_SUGGESTED');
create index appointment_requests_queue_idx on public.appointment_requests (salon_id, status, created_at);
create trigger appointment_requests_touch before update on public.appointment_requests
  for each row execute function app_private.touch_updated_at();

create table public.approval_logs (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  request_id uuid,
  appointment_id uuid,
  action text not null check (action in (
    'APPROVE', 'REJECT', 'REQUEST_INFO', 'SUGGEST_TIME', 'ASSIGN_STAFF', 'NOTE',
    'COMPLETE', 'NO_SHOW', 'CANCEL', 'ACCEPT_ALTERNATIVE'
  )),
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role public.member_role,
  note text check (length(note) <= 2000),
  before_state jsonb,
  after_state jsonb,
  created_at timestamptz not null default now()
);
create index approval_logs_request_idx on public.approval_logs (request_id, created_at);
create index approval_logs_appt_idx on public.approval_logs (appointment_id, created_at);

-- ---------------------------------------------------------------- messaging & notifications
create table public.whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  conversation_id uuid,
  wa_message_id text not null unique,
  direction text not null check (direction in ('IN', 'OUT')),
  from_wa_id text,
  to_wa_id text,
  message_type text not null,
  body text,
  media_id text,
  status text not null default 'received' check (status in (
    'received', 'processing', 'processed', 'failed', 'sent', 'delivered', 'read', 'ignored'
  )),
  error text,
  raw jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (salon_id, conversation_id) references public.conversations (salon_id, id) on delete set null (conversation_id)
);
create index whatsapp_messages_conv_idx on public.whatsapp_messages (conversation_id, created_at);
create trigger whatsapp_messages_touch before update on public.whatsapp_messages
  for each row execute function app_private.touch_updated_at();

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  salon_id uuid not null references public.salons(id) on delete cascade,
  event public.notification_event not null,
  channel public.notification_channel not null,
  customer_id uuid,
  appointment_id uuid,
  request_id uuid,
  conversation_id uuid,
  recipient text,
  language public.lang not null default 'en',
  payload jsonb not null default '{}'::jsonb,
  idempotency_key text not null,
  status public.notification_status not null default 'PENDING',
  attempts integer not null default 0,
  last_error text,
  provider_message_id text,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (salon_id, idempotency_key)
);
create index notifications_due_idx on public.notifications (next_attempt_at) where status = 'PENDING';
create index notifications_salon_idx on public.notifications (salon_id, created_at desc);
create trigger notifications_touch before update on public.notifications
  for each row execute function app_private.touch_updated_at();

create table public.audit_logs (
  id bigint generated always as identity primary key,
  salon_id uuid references public.salons(id) on delete set null,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_type text not null check (actor_type in ('USER', 'AI', 'SYSTEM', 'WEBHOOK')),
  action text not null,
  entity_type text not null,
  entity_id uuid,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_logs_salon_idx on public.audit_logs (salon_id, created_at desc);

-- Logs are append-only, even for privileged roles that bypass RLS.
create or replace function app_private.forbid_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Allow only the FK-driven "set null" of actor/salon references (user or salon erasure).
  if tg_op = 'UPDATE'
     and (to_jsonb(new) - 'actor_user_id' - 'salon_id') = (to_jsonb(old) - 'actor_user_id' - 'salon_id')
     and (new.actor_user_id is null or new.actor_user_id = old.actor_user_id)
     and (new.salon_id is null or new.salon_id = old.salon_id) then
    return new;
  end if;
  raise exception 'append-only table: % is not allowed on %', tg_op, tg_table_name
    using errcode = 'insufficient_privilege';
end $$;
create trigger approval_logs_append_only before update or delete on public.approval_logs
  for each row execute function app_private.forbid_mutation();
create trigger audit_logs_append_only before update or delete on public.audit_logs
  for each row execute function app_private.forbid_mutation();
