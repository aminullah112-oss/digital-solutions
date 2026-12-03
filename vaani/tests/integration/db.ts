import pg from "pg";
import { randomUUID } from "node:crypto";

export const DB_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/vaani_test";
export const pool = new pg.Pool({ connectionString: DB_URL, max: 8 });

export type Actor = { kind: "anon" } | { kind: "user"; id: string } | { kind: "service" };
export const anon: Actor = { kind: "anon" };
export const service: Actor = { kind: "service" };
export const user = (id: string): Actor => ({ kind: "user", id });

/** Runs `sql` in its own transaction as the given Supabase role (RLS applies except for service). */
export async function as<T extends pg.QueryResultRow = any>(actor: Actor, sql: string, params: unknown[] = []) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    if (actor.kind === "anon") {
      await client.query(`select set_config('request.jwt.claims', '{"role":"anon"}', true)`);
      await client.query("set local role anon");
    } else if (actor.kind === "user") {
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ sub: actor.id, role: "authenticated" }),
      ]);
      await client.query("set local role authenticated");
    } else {
      await client.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
      await client.query("set local role service_role");
    }
    const res = await client.query<T>(sql, params);
    await client.query("commit");
    return res;
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

export async function root(sql: string, params: unknown[] = []) {
  return pool.query(sql, params);
}

export async function createUser(email = `${randomUUID()}@test.local`) {
  const { rows } = await root("insert into auth.users (email) values ($1) returning id", [email]);
  return { id: rows[0].id as string, email };
}

/** Salon-local wall time (Asia/Kolkata) N days from today, as an ISO UTC instant. */
export async function localInstant(daysAhead: number, hhmm: string, tz = "Asia/Kolkata") {
  const { rows } = await root(
    `select ((((now() at time zone $3)::date + $1::int) + $2::time) at time zone $3) as t`,
    [daysAhead, hhmm, tz],
  );
  return (rows[0].t as Date).toISOString();
}

export interface SalonFixture {
  salonId: string;
  owner: { id: string; email: string };
  receptionist: { id: string; email: string };
  stylistUser: { id: string; email: string };
  staffIds: string[];
  haircutId: string;
  facialId: string;
}

/** Creates a salon through the real onboarding flow, then configures it as the owner. */
export async function createSalon(slug: string, staffCount = 1): Promise<SalonFixture> {
  const admin = await createUser();
  await root("insert into public.super_admins (user_id) values ($1)", [admin.id]);
  const { rows: [{ code }] } = await as(user(admin.id), "select public.create_salon_invite('test') as code");
  const owner = await createUser();
  const { rows: [{ salon_id }] } = await as(
    user(owner.id),
    "select public.onboard_salon($1, $2, $3, 'Asia/Kolkata', '+919800000000', 'Owner') as salon_id",
    [code, `Salon ${slug}`, slug],
  );
  const o = user(owner.id);
  // Open every day 09:00-20:00 so tests don't depend on the weekday they run.
  await as(o, "delete from public.salon_working_hours where salon_id = $1", [salon_id]);
  await as(o, `insert into public.salon_working_hours (salon_id, weekday, opens_at, closes_at)
               select $1, d, '09:00', '20:00' from generate_series(0, 6) d`, [salon_id]);
  const staffIds: string[] = [];
  for (let i = 0; i < staffCount; i++) {
    const { rows } = await as(o, "insert into public.staff (salon_id, display_name) values ($1, $2) returning id",
      [salon_id, `Stylist ${i + 1}`]);
    staffIds.push(rows[0].id);
  }
  const { rows: [h] } = await as(o, `insert into public.services (salon_id, name_en, name_ta, price, duration_minutes, aliases)
     values ($1, 'Haircut', 'ஹேர் கட்', 300, 30, '{hair cut,mudi vettu}') returning id`, [salon_id]);
  const { rows: [f] } = await as(o, `insert into public.services (salon_id, name_en, name_ta, price, duration_minutes)
     values ($1, 'Facial', 'ஃபேஷியல்', 1200, 60) returning id`, [salon_id]);
  const receptionist = await createUser();
  await as(o, "select public.add_salon_member($1, $2, 'receptionist')", [salon_id, receptionist.email]);
  const stylistUser = await createUser();
  await as(o, "select public.add_salon_member($1, $2, 'staff')", [salon_id, stylistUser.email]);
  return { salonId: salon_id, owner, receptionist, stylistUser, staffIds, haircutId: h.id, facialId: f.id };
}

export async function submitBooking(
  f: SalonFixture,
  opts: { startsAt: string; phone?: string; key?: string; serviceId?: string; channel?: string; conversationId?: string },
) {
  const { rows } = await as(service, "select public.submit_booking_request($1::jsonb) as r", [
    JSON.stringify({
      salon_id: f.salonId,
      service_id: opts.serviceId ?? f.haircutId,
      starts_at: opts.startsAt,
      customer_name: "Arun",
      phone_e164: opts.phone ?? "+919876543210",
      language: "ta",
      channel: opts.channel ?? "WEB_CHAT",
      conversation_id: opts.conversationId,
      idempotency_key: opts.key ?? randomUUID(),
      summary: "Haircut tomorrow 5pm",
    }),
  ]);
  return rows[0].r as { request_id: string; appointment_id: string; status: string; duplicate: boolean };
}
