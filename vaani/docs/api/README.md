# Edge Function API

Base URL: `https://<project-ref>.supabase.co/functions/v1`. Every call sends `apikey: <anon key>`.

## `POST /assistant?action=…` (public website assistant)

Browser calls are accepted only from `ALLOWED_ORIGINS`. After `start`, send the returned token in the `x-vaani-session` header.

| action | body | response |
|---|---|---|
| `start` | `{ "salon_slug": "glow", "language": "ta" \| "en" }` | `{ token, conversation_id, welcome, language, voice_available }` |
| `message` | `{ "text": "...", "language": "ta" }` (≤ 1000 chars) | `{ reply, language, mode: "AI" \| "HUMAN", actions: string[] }`; `actions` contains `booking_submitted` when a request was created |
| `voice` | multipart: `audio` (≤ 5 MB), `language`, `consent=true`, `speak` | as `message`, plus `transcript`, `audio` (base64 or null), `audio_mime` |
| `poll` | `{ "since": ISO timestamp }` | `{ messages: [{ id, sender: "STAFF" \| "SYSTEM", content, created_at }], mode }` |

Errors: `{ "error": CODE }` with status 400 `EMPTY_MESSAGE` / `NO_AUDIO` / `VOICE_CONSENT_REQUIRED`, 401 `INVALID_SESSION`,
404 `SALON_NOT_FOUND`, 413 `MESSAGE_TOO_LONG` / `AUDIO_TOO_LONG`, 429 `CONVERSATION_LIMIT` (80 messages) / `BUSY`
(more than `WEB_CONVERSATION_LIMIT` new chats per salon in 10 minutes), 503 `VOICE_UNAVAILABLE`.

## `GET|POST /whatsapp-webhook` (Meta)

* `GET` with `hub.mode=subscribe&hub.verify_token=…&hub.challenge=…` echoes the challenge when the token matches `WHATSAPP_VERIFY_TOKEN`.
* `POST` requires `X-Hub-Signature-256` (HMAC-SHA256 of the raw body with `WHATSAPP_APP_SECRET`). Unsigned or badly signed: 401.
  Messages are de-duplicated on `wa_message_id`. The function answers 200 quickly and processes in the background.
* The salon is resolved from `metadata.phone_number_id` = `salons.whatsapp_phone_number_id`.
* Text and voice notes (audio is downloaded from Meta, transcribed and stored in the private `voice-notes` bucket) are supported.

## `POST /notifications-dispatch`

`Authorization: Bearer <DISPATCH_SECRET>` (pg_cron) or a signed-in staff JWT (the dashboard calls it after each decision).
Runs housekeeping (expire holds, enqueue reminders) and sends up to 25 due notifications. Response: `{ sent, failed, housekeeping }`.

## WhatsApp message templates

Outside the 24-hour customer service window WhatsApp only delivers pre-approved templates. Create these in Meta Business
Manager (category **Utility**, languages `ta` and `en`) and enter their names in **Settings → WhatsApp**:

| Event | Suggested name | Body parameters (in order) |
|---|---|---|
| APPROVED | `vaani_booking_approved` | {{1}} salon, {{2}} service, {{3}} date and time |
| REJECTED | `vaani_booking_declined` | {{1}} salon, {{2}} service, {{3}} date and time |
| NEEDS_INFO | `vaani_more_info` | {{1}} salon, {{2}} service, {{3}} requested date and time (body asks them to reply in chat) |
| ALTERNATIVE_SUGGESTED | `vaani_alternative_time` | {{1}} salon, {{2}} service, {{3}} proposed date and time |
| RESCHEDULED | `vaani_rescheduled` | {{1}} salon, {{2}} service, {{3}} new date and time |
| CANCELLED | `vaani_cancelled` | {{1}} salon, {{2}} service, {{3}} date and time |
| REMINDER | `vaani_reminder` | {{1}} salon, {{2}} service, {{3}} date and time |

The parameter order is defined in `_shared/notify-format.ts` (`templateParams`). If an event has no template and the
window is closed, the notification is marked FAILED ("Outside 24h window and no template configured"), never sent as free text.

## Database RPCs used by the dashboard

`approve_request`, `reject_request`, `request_more_info`, `suggest_alternative`, `assign_staff`, `add_internal_note`,
`set_appointment_outcome`, `staff_create_request`, `check_request_availability`, `staff_send_message`,
`set_conversation_mode`, `add_salon_member`, `update_salon_member`, `my_salons`, `analytics_summary`,
`export_customer_data`, `erase_customer`, `retry_notification`, `mark_dashboard_notifications_read`,
`create_salon_invite` (super admin), `onboard_salon`. Signatures are in `supabase/migrations/`.
