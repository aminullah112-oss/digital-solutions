# Vaani · வாணி: Tamil AI receptionist for salons

A multi-tenant booking assistant for salons and barbershops. Customers chat or speak in Tamil, Tanglish or English
on the salon's booking link or on WhatsApp. Vaani collects the service, time, name and phone, checks the salon's real
availability and sends a **request**. A receptionist or manager approves, rejects, asks for more information or
suggests another time, and only then is the customer told.

The AI cannot confirm appointments, quote prices outside the service list or invent availability. See
[docs/architecture](docs/architecture/README.md) for how that's enforced.

## Stack

React 19 + TypeScript + Vite + Tailwind 4 + Radix UI · TanStack Query · React Hook Form + Zod · Supabase (Postgres, Auth,
Realtime, Storage, Edge Functions on Deno) · OpenAI (optional; a rule-based Tamil/English extractor works without it) ·
OpenAI or Sarvam speech · WhatsApp Cloud API · Netlify.

## Run locally

```bash
npm ci
cp .env.example .env.local      # set VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
npm run dev
```

## Tests

| Command | What it runs |
|---|---|
| `npm test` | Unit and component tests (engine, Tamil/Tanglish extraction, WhatsApp signing, assistant UI) |
| `npm run test:db` | Postgres integration tests: RLS, roles, booking, approvals, double booking, outbox, analytics, erasure. Needs Postgres 16 at `TEST_DATABASE_URL`. |
| `npm run check:functions` | `deno check` of the Edge Functions (`npx deno` works) |
| `npm run test:e2e` | Playwright: Tamil booking → approval → customer notified, against a real Supabase stack |
| `npm run build` | Typecheck + production build |

## Docs

* [Architecture, request lifecycle, speech provider evaluation](docs/architecture/README.md)
* [Deployment and production checklist](docs/deployment/README.md)
* [Security model](docs/security/README.md)
* [Edge Function API and WhatsApp templates](docs/api/README.md)
