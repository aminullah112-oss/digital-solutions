-- Row Level Security.
-- Principles:
--   * anon has NO direct table access. Public flows (website chat, catalogue) go through
--     Edge Functions (service role, server-side checks) or narrowly-scoped RPCs.
--   * authenticated users see only salons they are active members of (salon_members),
--     never anything derived from user-editable JWT metadata.
--   * State-changing workflow operations (approve, reject, ...) are SECURITY DEFINER RPCs
--     that check roles explicitly; there are deliberately no UPDATE policies on
--     appointments / appointment_requests.

-- ---------------------------------------------------------------- authorization helpers
create or replace function app_private.is_super_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.super_admins where user_id = auth.uid())
$$;

create or replace function app_private.member_role_in(p_salon uuid) returns public.member_role
language sql stable security definer set search_path = '' as $$
  select m.role
  from public.salon_members m
  join public.salons s on s.id = m.salon_id and s.deleted_at is null
  where m.salon_id = p_salon and m.user_id = auth.uid() and m.is_active
$$;

create or replace function app_private.is_member(p_salon uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app_private.member_role_in(p_salon) is not null or app_private.is_super_admin()
$$;

create or replace function app_private.has_role(p_salon uuid, p_roles public.member_role[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(app_private.member_role_in(p_salon) = any (p_roles), false) or app_private.is_super_admin()
$$;

grant usage on schema app_private to authenticated, service_role;
grant execute on all functions in schema app_private to authenticated, service_role;
revoke execute on all functions in schema app_private from anon, public;

-- ---------------------------------------------------------------- baseline privileges
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;
-- Writes to these tables happen only through RPCs or the service role.
revoke insert, update, delete on public.appointments, public.appointment_requests, public.approval_logs,
  public.audit_logs, public.notifications, public.whatsapp_messages, public.salon_members,
  public.super_admins, public.salon_invites, public.subscriptions, public.conversations,
  public.conversation_messages, public.consent_records, public.salons
  from authenticated;
revoke all on public.super_admins, public.salon_invites from authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'salons','salon_settings','user_profiles','salon_members','super_admins','salon_invites','subscriptions',
    'service_categories','services','staff','staff_services','salon_working_hours','salon_closures',
    'staff_availability','staff_time_off','customers','conversations','conversation_messages',
    'consent_records','appointments','appointment_requests','approval_logs','whatsapp_messages',
    'notifications','audit_logs'
  ] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- ---------------------------------------------------------------- policies
-- salons
create policy salons_select on public.salons for select to authenticated
  using (app_private.is_member(id));
grant update (name, phone, address, timezone) on public.salons to authenticated;
create policy salons_update on public.salons for update to authenticated
  using (app_private.has_role(id, '{owner,manager}')) with check (app_private.has_role(id, '{owner,manager}'));

-- salon_settings
create policy salon_settings_select on public.salon_settings for select to authenticated
  using (app_private.is_member(salon_id));
create policy salon_settings_update on public.salon_settings for update to authenticated
  using (app_private.has_role(salon_id, '{owner,manager}')) with check (app_private.has_role(salon_id, '{owner,manager}'));
revoke insert, delete on public.salon_settings from authenticated;

-- user_profiles: own row, plus colleagues' names for display
create policy user_profiles_select on public.user_profiles for select to authenticated
  using (
    id = auth.uid()
    or exists (
      select 1 from public.salon_members mine
      join public.salon_members theirs on theirs.salon_id = mine.salon_id
      where mine.user_id = auth.uid() and mine.is_active and theirs.user_id = user_profiles.id
    )
  );
create policy user_profiles_insert on public.user_profiles for insert to authenticated
  with check (id = auth.uid());
create policy user_profiles_update on public.user_profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- salon_members
create policy salon_members_select on public.salon_members for select to authenticated
  using (user_id = auth.uid() or app_private.is_member(salon_id));

-- subscriptions
create policy subscriptions_select on public.subscriptions for select to authenticated
  using (app_private.has_role(salon_id, '{owner,manager}'));

-- Catalogue / configuration tables: all members read, owner+manager write.
do $$
declare t text;
begin
  foreach t in array array[
    'service_categories','services','staff','staff_services','salon_working_hours',
    'salon_closures','staff_availability','staff_time_off'
  ] loop
    execute format($f$create policy %1$s_select on public.%1$I for select to authenticated
      using (app_private.is_member(salon_id))$f$, t);
    execute format($f$create policy %1$s_insert on public.%1$I for insert to authenticated
      with check (app_private.has_role(salon_id, '{owner,manager}'))$f$, t);
    execute format($f$create policy %1$s_update on public.%1$I for update to authenticated
      using (app_private.has_role(salon_id, '{owner,manager}'))
      with check (app_private.has_role(salon_id, '{owner,manager}'))$f$, t);
    execute format($f$create policy %1$s_delete on public.%1$I for delete to authenticated
      using (app_private.has_role(salon_id, '{owner,manager}'))$f$, t);
  end loop;
end $$;
-- Moving a row to another tenant is blocked by each policy's WITH CHECK (caller must manage the target salon).

-- customers: front desk manages, stylists read
create policy customers_select on public.customers for select to authenticated
  using (app_private.is_member(salon_id) and deleted_at is null);
create policy customers_insert on public.customers for insert to authenticated
  with check (app_private.has_role(salon_id, '{owner,manager,receptionist}'));
create policy customers_update on public.customers for update to authenticated
  using (app_private.has_role(salon_id, '{owner,manager,receptionist}') and deleted_at is null)
  with check (app_private.has_role(salon_id, '{owner,manager,receptionist}') and deleted_at is null);
revoke delete on public.customers from authenticated; -- erasure goes through erase_customer()

-- conversations & messages: front desk; stylists don't need customer chat logs
create policy conversations_select on public.conversations for select to authenticated
  using (app_private.has_role(salon_id, '{owner,manager,receptionist}'));
create policy conversation_messages_select on public.conversation_messages for select to authenticated
  using (app_private.has_role(salon_id, '{owner,manager,receptionist}'));
create policy consent_records_select on public.consent_records for select to authenticated
  using (app_private.has_role(salon_id, '{owner,manager}'));

-- appointments & requests: all members read (stylists need their schedule)
create policy appointments_select on public.appointments for select to authenticated
  using (app_private.is_member(salon_id));
create policy appointment_requests_select on public.appointment_requests for select to authenticated
  using (app_private.has_role(salon_id, '{owner,manager,receptionist}'));
create policy approval_logs_select on public.approval_logs for select to authenticated
  using (app_private.has_role(salon_id, '{owner,manager,receptionist}'));

create policy notifications_select on public.notifications for select to authenticated
  using (app_private.has_role(salon_id, '{owner,manager,receptionist}'));
create policy whatsapp_messages_select on public.whatsapp_messages for select to authenticated
  using (app_private.has_role(salon_id, '{owner,manager}'));
create policy audit_logs_select on public.audit_logs for select to authenticated
  using (salon_id is not null and app_private.has_role(salon_id, '{owner,manager}'));

-- super_admins / salon_invites: no policies => only service role / definer functions.
