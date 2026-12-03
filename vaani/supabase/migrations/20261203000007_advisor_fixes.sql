-- Fixes from the Supabase security/performance advisors.

-- ---------------------------------------------------------------- RLS: evaluate auth.uid() once per query
-- `(select auth.uid())` becomes an InitPlan instead of being re-evaluated for every row.
drop policy user_profiles_select on public.user_profiles;
create policy user_profiles_select on public.user_profiles for select to authenticated
  using (
    id = (select auth.uid())
    or exists (
      select 1 from public.salon_members mine
      join public.salon_members theirs on theirs.salon_id = mine.salon_id
      where mine.user_id = (select auth.uid()) and mine.is_active and theirs.user_id = user_profiles.id
    )
  );
drop policy user_profiles_insert on public.user_profiles;
create policy user_profiles_insert on public.user_profiles for insert to authenticated
  with check (id = (select auth.uid()));
drop policy user_profiles_update on public.user_profiles;
create policy user_profiles_update on public.user_profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
drop policy salon_members_select on public.salon_members;
create policy salon_members_select on public.salon_members for select to authenticated
  using (user_id = (select auth.uid()) or app_private.is_member(salon_id));

-- ---------------------------------------------------------------- FK indexes on real access paths
-- Customer-scoped lookups (history, export, erase_customer). Composite so they also cover the (salon_id, customer_id) FKs.
create index conversations_customer_idx on public.conversations (salon_id, customer_id) where customer_id is not null;
create index appointment_requests_customer_idx on public.appointment_requests (salon_id, customer_id);
create index appointment_requests_conversation_idx on public.appointment_requests (salon_id, conversation_id) where conversation_id is not null;
create index appointment_requests_appointment_idx on public.appointment_requests (salon_id, appointment_id) where appointment_id is not null;
create index notifications_customer_idx on public.notifications (customer_id) where customer_id is not null;

drop index public.appointments_customer_idx;
create index appointments_customer_idx on public.appointments (salon_id, customer_id, starts_at desc);
drop index public.consent_records_customer_idx;
create index consent_records_customer_idx on public.consent_records (salon_id, customer_id) where customer_id is not null;

-- Deleting an auth user runs ON DELETE SET NULL / CASCADE on these; without an index each is a full scan.
create index staff_user_idx on public.staff (user_id) where user_id is not null;
create index appointments_approved_by_idx on public.appointments (approved_by) where approved_by is not null;
create index appointment_requests_decided_by_idx on public.appointment_requests (decided_by) where decided_by is not null;
create index approval_logs_actor_idx on public.approval_logs (actor_user_id) where actor_user_id is not null;
create index audit_logs_actor_idx on public.audit_logs (actor_user_id) where actor_user_id is not null;
create index conversation_messages_sent_by_idx on public.conversation_messages (sent_by) where sent_by is not null;
