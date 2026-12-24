-- Per-salon TTS voice (e.g. the owner's ElevenLabs voice clone).
-- Stored on salons, not salon_settings: members may only update salons(name, phone, address, timezone)
-- (column grant in 20261203000002_rls.sql), so only the platform operator can attach a voice. A cloned
-- voice of a real person must only be linked once that person's written consent is on file.
alter table public.salons
  add column tts_voice_id text check (tts_voice_id ~ '^[A-Za-z0-9]{10,40}$');

comment on column public.salons.tts_voice_id is
  'TTS provider voice id for this salon (ElevenLabs). Null = platform default voice. Set only by the platform operator after recorded consent of the voice owner.';
