# VAANI handover status (4 December 2026)

Live app: https://vaani-salon.netlify.app · Pilot salon: H&S Salon (`/s/h-s-salon`)
Supabase project: `bjroojwhlhmapwgvqdqs` (ap-south-1) · Netlify site: `vaani-salon` · Branch: `ccr-f9a4421f-b092zm`

## Completed

**Product**
- Website chat booking in Tamil and English, using a rule-based parser when no AI key is set.
- Staff dashboard covering approvals, appointments, customers, services, staff, availability, notifications, analytics and settings.
- Human approval for every booking, reschedule, cancellation and discount. The customer is notified only after a person approves.
- Database rule that stops two bookings for the same stylist overlapping.
- Approval and audit logs.
- Customer data export and erasure, including stored voice-note files.
- Chat request card that follows the real request status (pending, confirmed, declined, salon replied, closed).
- Per-salon assistant persona (Settings → Assistant). H&S presents it as "Gopinath's AI assistant" / "கோபிநாத் அவர்களின் AI உதவியாளர்". The "AI assistant" wording is added by code and can't be removed, and the model is told never to claim to be Gopinath.

**Security**
- RLS on all 25 tables. Anonymous users can call only the public catalogue function.
- No admin role can be self-assigned. The first super admin was set directly in the database.
- CORS fails closed. WhatsApp webhook signatures are checked and fail closed.
- Secrets live only in Supabase (`DISPATCH_SECRET` was generated server-side and never displayed).
- Supabase advisors were run. RLS initplan and the important foreign-key indexes were fixed; the remaining findings are intentional and documented.

**Infrastructure**
- 8 migrations applied.
- 3 Edge Functions deployed: `assistant`, `whatsapp-webhook`, `notifications-dispatch`.
- pg_cron runs the dispatcher every minute.
- Netlify site with CSP, HSTS and frame-blocking headers.
- Auth site URL and redirect URLs set.

**Testing**
- 109 unit tests and 51 database tests.
- CI covers typecheck, unit, database and build, plus Playwright end-to-end tests against a local Supabase.

**Live acceptance test passed:** a booking request came in, a person approved it, the status became APPROVED, and the customer was notified in chat.

**Pilot data**
- H&S Salon has an owner, stylists Priya and Karthik, and hours Mon–Sat 10:00–20:00 IST.
- 17 draft services were loaded inactive at ₹0. The owner sets real prices and activates them.

**WhatsApp (partly done)**
- Meta app created (App ID `2890684131380449`).
- Webhook verified, subscribed to `messages` only.
- Verify token saved in Supabase.
- Template wording is Meta-compliant (`docs/api/README.md`).

## Pending before launch

| # | Item | Owner | Blocks |
|---|---|---|---|
| 1 | Save `WHATSAPP_APP_SECRET` in Supabase | Salon / operator | Any inbound WhatsApp message |
| 2 | Claim the test number (Meta error so far), or register the real salon number | Operator (Chrome assisting) | Phone number ID, WhatsApp Business Account, access token |
| 3 | System-user permanent token saved as `WHATSAPP_ACCESS_TOKEN` | Operator | Sending WhatsApp messages |
| 4 | Submit the 6 templates (EN + TA), then enter their names in Settings | Chrome + operator | Messages outside the 24-hour window (reminders, late approvals) |
| 5 | Privacy policy page at `/privacy` (needs operator name and contact email) | Dev, after details are given | Publishing the Meta app (real messages) |
| 6 | Publish the Meta app; add a payment method | Operator | Real customer messages; template sends |
| 7 | Meta business verification (GST or shop licence) | Salon owner | Higher limits, display name |
| 8 | Link the phone number ID to the salon, then run the live WhatsApp test | Dev | WhatsApp go-live sign-off |
| 9 | Set real prices and activate services | Salon owner | Customers seeing any services |
| 10 | Custom SMTP (the built-in sender allows 2 emails an hour) | Operator | Staff sign-ups and password resets |
| 11 | Optional: `OPENAI_API_KEY` (or verify Sarvam) | Operator | Voice on web, WhatsApp voice notes, free-form answers |
| 12 | Cancel the 2 test Beard Trim bookings (Karthik, 5 and 7 Dec) | Owner / dev | Karthik's calendar |
| 13 | Remembering the chat after the tab is closed or reloaded (recommended) | Dev | Customers coming back to see their status |
| 14 | Revoke the Supabase personal access token after setup | Operator | Security hygiene |
| 15 | Decide the Supabase plan (free projects pause after a week idle) | Operator | Uptime |
| 16 | Gopinath's voice clone: his written consent, a clean 2–3 min recording (voice recorder app, not WhatsApp), ElevenLabs (chosen provider; Starter $6/mo for a quick clone, Creator $22/mo for a Professional clone, billed to H&S at cost) with `ELEVENLABS_API_KEY` and voice ID saved in Supabase | Salon owner + operator | Replies spoken in his voice (dev then wires the TTS provider and tests with real audio) |

## Proposed next phases
See `docs/proposal/vaani-proposal-{1,2,3}.png`.
- **Voice:** switch on web voice and WhatsApp voice notes (already built).
- **Phone-call agent:** phase 2, starting with a pilot.
- **Instagram DMs:** reuses the WhatsApp engine and approval flow. Replies only within the 24-hour window, and needs Meta app review.
