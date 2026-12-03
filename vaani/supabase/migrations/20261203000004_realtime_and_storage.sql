-- Realtime: dashboard subscribes to these tables; RLS still applies to change events.
alter publication supabase_realtime add table
  public.appointment_requests, public.appointments, public.conversations,
  public.conversation_messages, public.notifications;

-- Voice notes are stored in a private bucket, accessed only by Edge Functions (service role)
-- and front-desk members of the owning salon. Object path convention: <salon_id>/<conversation_id>/<uuid>.<ext>
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('voice-notes', 'voice-notes', false, 16777216,
      array['audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/wav', 'audio/aac', 'audio/amr'])
    on conflict (id) do nothing;

    execute $p$
      create policy voice_notes_front_desk_read on storage.objects for select to authenticated
      using (
        bucket_id = 'voice-notes'
        and app_private.has_role(((storage.foldername(name))[1])::uuid, '{owner,manager,receptionist}')
      )
    $p$;
  end if;
end $$;
