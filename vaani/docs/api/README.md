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
Manager and enter their names in **Settings → WhatsApp**.

Meta rejects bodies that start or end with a variable, or that put two variables next to each other, so every body
below has fixed text around its variables. Parameters are always `{{1}}` salon, `{{2}}` service, `{{3}}` date and time
(for ALTERNATIVE_SUGGESTED, `{{3}}` is the proposed time). Approved reschedules are sent as APPROVED.

| Event | Name | English body | Tamil body |
|---|---|---|---|
| APPROVED | `vaani_approved` | Good news from {{1}}: your {{2}} appointment on {{3}} is confirmed. ✅ | நற்செய்தி! {{1}}: உங்கள் {{2}} முன்பதிவு {{3}}-க்கு உறுதிப்படுத்தப்பட்டது. ✅ |
| REJECTED | `vaani_rejected` | Update from {{1}}: sorry, we can't accept your {{2}} request for {{3}}. Reply to pick another time. | சலூன் அறிவிப்பு – {{1}}: மன்னிக்கவும், உங்கள் {{2}} கோரிக்கையை ({{3}}) ஏற்க முடியவில்லை. வேறு நேரம் தேர்வு செய்ய பதில் அனுப்புங்கள். |
| ALTERNATIVE_SUGGESTED | `vaani_alternative` | Update from {{1}}: we can't do your {{2}} at the time you asked. Would {{3}} work for you? Reply yes or no. | சலூன் அறிவிப்பு – {{1}}: நீங்கள் கேட்ட நேரத்தில் {{2}} செய்ய இயலவில்லை. {{3}} உங்களுக்கு சரியா? சரி / இல்லை என பதில் அனுப்புங்கள். |
| INFO_REQUESTED | `vaani_info` | Message from {{1}}: we have a question about your {{2}} request for {{3}}. Please reply to this message. | சலூன் செய்தி – {{1}}: உங்கள் {{2}} கோரிக்கை ({{3}}) பற்றி ஒரு கேள்வி உள்ளது. இந்தச் செய்திக்கு பதில் அனுப்புங்கள். |
| CANCELLED | `vaani_cancelled` | Update from {{1}}: your {{2}} appointment on {{3}} has been cancelled. | சலூன் அறிவிப்பு – {{1}}: உங்கள் {{2}} முன்பதிவு ({{3}}) ரத்து செய்யப்பட்டது. |
| REMINDER | `vaani_reminder` | ⏰ Reminder: your {{2}} at {{1}} is on {{3}}. See you then! | ⏰ நினைவூட்டல்: {{1}}-ல் உங்கள் {{2}} சந்திப்பு {{3}} அன்று. உங்களை எதிர்பார்க்கிறோம்! |

Create each with category **Utility** and languages **English** (`en`, not `en_US`) and **Tamil** (`ta`); VAANI sends
those exact codes. The event list lives in `src/lib/whatsapp-templates.ts`; a unit test fails if it drifts from the
database enum or the events the SQL emits.

The parameter order is defined in `_shared/notify-format.ts` (`templateParams`). If an event has no template and the
window is closed, the notification is marked FAILED ("Outside 24h window and no template configured"), never sent as free text.

## Database RPCs used by the dashboard

`approve_request`, `reject_request`, `request_more_info`, `suggest_alternative`, `assign_staff`, `add_internal_note`,
`set_appointment_outcome`, `staff_create_request`, `check_request_availability`, `staff_send_message`,
`set_conversation_mode`, `add_salon_member`, `update_salon_member`, `my_salons`, `analytics_summary`,
`export_customer_data`, `erase_customer`, `retry_notification`, `mark_dashboard_notifications_read`,
`create_salon_invite` (super admin), `onboard_salon`. Signatures are in `supabase/migrations/`.
