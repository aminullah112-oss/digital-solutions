# Architecture

## Components

```
 Customer (browser)                 Customer (WhatsApp)
   /s/:slug  ──HTTPS──┐                 │  Meta Cloud API webhook (signed)
                      ▼                 ▼
            Edge Function: assistant   Edge Function: whatsapp-webhook
                      └───────┬─────────┘
                              ▼
                  _shared/engine.ts  (state machine, bilingual templates)
                     │  ▲            │
        LLM (optional, OpenAI)       │ SECURITY DEFINER RPCs (service role)
        returns a validated          ▼
        TurnSignal only     Postgres (Supabase) ── RLS ── Staff dashboard (React, anon key + user JWT)
                                     │  notifications outbox (same transaction as the decision)
                                     ▼
                     Edge Function: notifications-dispatch  ◀── pg_cron every minute / dashboard kick
                       → WhatsApp (free text in 24 h window, template outside)  → website chat (SYSTEM message)
```

| Piece | Where | Notes |
|---|---|---|
| Dashboard + public assistant page | `src/` (Vite, React 19, TanStack Query, RHF + Zod) | Uses only the anon key. All authorization is server-side. |
| Conversation engine | `supabase/functions/_shared/` | Runtime-agnostic TypeScript, unit-tested in Node and type-checked in Deno. |
| Business rules | `supabase/migrations/*.sql` | Booking, approval, holds, outbox, analytics and privacy are Postgres functions, so they're atomic and testable. |
| Speech | `_shared/speech.ts` | `SpeechToText` / `TextToSpeech` interfaces. OpenAI and Sarvam adapters, chosen by env. |

## Why the AI can't confirm a booking

1. The LLM never writes text that reaches the customer for booking-critical steps. It returns a `TurnSignal`
   (intent, service id, date, time, name, phone), validated with Zod. Ids that aren't in the salon catalogue,
   and phone digits or names that don't appear in the customer's message, are dropped.
2. Every booking reply (summary, "request received", "slot not available") comes from fixed bilingual templates in `replies.ts`.
3. Free-text answers (FAQ) pass `guardFreeText`, which blocks confirmation wording and any price not in the catalogue.
4. The only database call the engine can make is `submit_booking_request` / `submit_change_request`, which create
   `PENDING_APPROVAL` / `RESCHEDULE_REQUESTED` rows. `approve_request` requires an authenticated owner, manager or receptionist.
5. The customer message saying "confirmed" is produced by `notify-format.ts` from an `APPROVED` notification,
   which only `approve_request` inserts, in the same transaction that sets the status.

## Request lifecycle

```
customer confirms summary
  └─ submit_booking_request (idempotent key = conversation + draft)
       ├─ appointment PENDING_APPROVAL, hold_expires_at = now + hold_minutes
       ├─ appointment_request PENDING_APPROVAL (+ suggested free stylist)
       └─ notification APPROVAL_REQUIRED → dashboard (realtime)

receptionist decides (one transaction each, audit + approval_logs rows):
  approve_request        → APPROVED   (exclusion constraint rejects overlap → SLOT_CONFLICT) + APPROVED notification
  reject_request         → REJECTED   + REJECTED notification
  request_more_info      → NEEDS_INFO + question to customer
  suggest_alternative    → ALTERNATIVE_SUGGESTED; customer "yes" → accept_alternative → back to PENDING_APPROVAL (never auto-approved)
  assign_staff / add_internal_note

hold expires (run_housekeeping) → EXPIRED, slot released, request EXPIRED
reschedule / cancel           → RESCHEDULE_REQUESTED / CANCELLATION request → same approval path
after the visit               → set_appointment_outcome COMPLETED (final price = actual revenue) | NO_SHOW
```

### Double booking

* `appointments_no_staff_overlap`: an `EXCLUDE USING gist (staff_id WITH =, tstzrange(starts_at, ends_at) WITH &&)`
  constraint over APPROVED / COMPLETED / RESCHEDULE_REQUESTED rows. Concurrent approvals of overlapping requests:
  exactly one commits (tested).
* Submissions take a per-salon advisory lock and count unexpired pending holds against capacity (stylists who can
  do the service, minus busy and held), so the assistant doesn't accept more requests for a slot than there are stylists.

### Time

All instants are `timestamptz` (UTC). Working hours are local `time` values interpreted in `salons.timezone`.
The UI and messages format in the salon's time zone (`Intl.DateTimeFormat` with `timeZone`).

### Notifications (outbox)

`notifications` rows are inserted inside the decision transaction with `unique (salon_id, idempotency_key)`, so a
retried decision can't produce a second message. The dispatcher claims rows with `FOR UPDATE SKIP LOCKED`, retries
with exponential backoff up to 5 attempts, and marks rows stuck in SENDING as FAILED rather than re-sending
(at-most-once beats a duplicate "confirmed" message). Staff can retry a FAILED row from the Notifications page
after reading the error.

## Speech provider evaluation (December 2026)

| | OpenAI `gpt-4o-transcribe` / `gpt-4o-mini-tts` | Sarvam `saarika:v2.5` / `bulbul:v2` |
|---|---|---|
| Tamil STT accuracy | Weak for Dravidian languages: OpenAI's own FLEURS numbers (Mar 2025) put Tamil WER around 30 %. | Built for Indian languages, including code-mixed Tanglish. |
| Tamil TTS | Multilingual voices; Tamil pronunciation is acceptable, with an English accent. | Native Indian voices. |
| Verified in this build | Adapter written against the documented API. **Not run against the live API yet** (no key). | Adapter written from public examples. **The docs site was unreachable from the build environment; verify the request shape before production.** |
| Default | Yes (one vendor, one key) | Recommended for Tamil-first salons once verified |

Switch with `SPEECH_STT_PROVIDER=sarvam` / `SPEECH_TTS_PROVIDER=sarvam` and `SARVAM_API_KEY`. Voice is disabled
(text keeps working) when the chosen provider has no key. Browser speech recognition isn't used.
