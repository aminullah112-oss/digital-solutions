-- Schedules the notification dispatcher (outbox sender + housekeeping) every minute.
-- Run ONCE per project in the SQL editor after deploying the functions. Not a migration:
-- it needs per-project secrets, which live in Supabase Vault, never in the repository.
--
-- 1. Store the two values in Vault (replace the placeholders in the SQL editor, do not commit them):
--      select vault.create_secret('https://<project-ref>.supabase.co/functions/v1', 'vaani_functions_url');
--      select vault.create_secret('<same value as the DISPATCH_SECRET function secret>', 'vaani_dispatch_secret');
-- 2. Run this file.

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.unschedule('vaani-dispatch') where exists (select 1 from cron.job where jobname = 'vaani-dispatch');

select cron.schedule(
  'vaani-dispatch',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'vaani_functions_url') || '/notifications-dispatch',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'vaani_dispatch_secret')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
  $$
);

-- Check it ran: select * from cron.job_run_details where jobid = (select jobid from cron.job where jobname = 'vaani-dispatch') order by start_time desc limit 5;
-- Responses:     select status_code, content from net._http_response order by created desc limit 5;
