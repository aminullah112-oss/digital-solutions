# Deployment

Target: Supabase (database, auth, realtime, storage, Edge Functions) + Netlify (static frontend).

## 1. Supabase project

```bash
npm i -g supabase            # or use npx supabase
supabase login
supabase link --project-ref <project-ref>
supabase db push             # applies supabase/migrations in order
```

Dashboard → Authentication:
* URL configuration: Site URL = `https://<your-domain>`, redirect URLs add `https://<your-domain>/auth/reset` and `https://<your-domain>/login`.
* Email: keep "Confirm email" on. Configure custom SMTP before launch (the built-in sender is rate limited).

## 2. Edge Functions

```bash
supabase secrets set \
  ALLOWED_ORIGINS=https://<your-domain> PUBLIC_APP_URL=https://<your-domain> \
  DISPATCH_SECRET=$(openssl rand -hex 32) \
  OPENAI_API_KEY=... OPENAI_MODEL=gpt-4.1-mini \
  SPEECH_STT_PROVIDER=openai SPEECH_TTS_PROVIDER=openai \
  WHATSAPP_ACCESS_TOKEN=... WHATSAPP_APP_SECRET=... WHATSAPP_VERIFY_TOKEN=$(openssl rand -hex 16) WHATSAPP_API_VERSION=v23.0

supabase functions deploy assistant --no-verify-jwt
supabase functions deploy whatsapp-webhook --no-verify-jwt
supabase functions deploy notifications-dispatch --no-verify-jwt
```

`--no-verify-jwt` matches `supabase/config.toml`: these functions authenticate callers themselves (session token, Meta
signature, dispatch secret or staff JWT). Keep the `DISPATCH_SECRET` value for step 3.

## 3. Dispatcher schedule

In the SQL editor, create the two Vault secrets described at the top of `supabase/cron/schedule-dispatcher.sql`, then run the file.
Check `cron.job_run_details` after a minute.

## 4. First super admin and salon

```sql
-- after the person has signed up and confirmed their email
insert into public.super_admins (user_id) select id from auth.users where email = 'admin@yourcompany.com';
```

They open `/admin/invites`, create an invite and send the link to the salon owner. The owner signs up and opens the link,
which creates the salon (Mon–Sat 09:00–20:00 by default). Then they add services, stylists and opening hours.

## 5. WhatsApp (Meta Cloud API)

1. Meta App → WhatsApp → Configuration → Webhook URL `https://<project-ref>.supabase.co/functions/v1/whatsapp-webhook`,
   verify token = `WHATSAPP_VERIFY_TOKEN`. Subscribe to `messages`.
2. Use a **System User** permanent token with `whatsapp_business_messaging` as `WHATSAPP_ACCESS_TOKEN`. Temporary 24-hour tokens expire.
3. Link the salon's number: `update public.salons set whatsapp_phone_number_id = '<phone_number_id>' where slug = '<slug>';`
4. Create the templates listed in `docs/api/README.md` and enter their names in Settings → WhatsApp.

## 6. Netlify

New site from Git → base directory `vaani` (build settings come from `vaani/netlify.toml`). Environment variables:
`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. Nothing else. If you use a custom Supabase domain, add it to `connect-src` in the CSP.

## End-to-end tests

CI (`.github/workflows/vaani-ci.yml`) starts a local Supabase stack, serves the functions with `AI_EXTRACTOR=rules`, builds
the app against it and runs Playwright. Locally:

```bash
supabase start
eval "$(supabase status -o env)"
export E2E_SUPABASE_URL=$API_URL E2E_ANON_KEY=$ANON_KEY E2E_SERVICE_ROLE_KEY=$SERVICE_ROLE_KEY E2E_DB_URL=$DB_URL
printf 'AI_EXTRACTOR=rules\nALLOWED_ORIGINS=http://localhost:4173\n' > /tmp/fn.env
supabase functions serve --env-file /tmp/fn.env &
VITE_SUPABASE_URL=$API_URL VITE_SUPABASE_ANON_KEY=$ANON_KEY npm run build
npm run test:e2e
```

## Production checklist

Do not announce the service until every box is ticked **on the live environment**.

- [ ] CI green on the deployed commit: typecheck, unit, database, Deno check, build, **end-to-end**.
- [ ] `supabase db push` applied all migrations; Database → Advisors (security and performance) shows no errors.
- [ ] `ALLOWED_ORIGINS` set to the production origin only.
- [ ] `DISPATCH_SECRET` set; cron job runs every minute (`cron.job_run_details` shows succeeded).
- [ ] Custom SMTP configured; sign-up confirmation and password reset emails arrive.
- [ ] OpenAI key set with a monthly spend limit; one live Tamil and one English test chat behave correctly.
- [ ] Voice: one live Tamil voice message transcribed acceptably with the chosen STT provider. If not, switch provider or disable voice.
- [ ] WhatsApp: webhook verified; inbound text and voice note answered; approval sent inside the 24 h window **and** via template outside it.
- [ ] Live acceptance run: Tamil booking → request appears → receptionist approves → customer receives approval (web and WhatsApp).
- [ ] Double booking: two overlapping requests for one stylist, approve both → second shows "slot taken".
- [ ] RLS spot check: a second salon's owner can't see the first salon's data.
- [ ] Netlify headers present (`curl -I`): CSP, HSTS, X-Frame-Options.
- [ ] Point-in-time recovery or daily backups enabled (Supabase Pro).
- [ ] Privacy notice and retention reviewed against DPDP Act 2023 for your deployment.
- [ ] Monitoring: Edge Function logs and failed notifications (Notifications page → status FAILED) checked daily for the first week.
