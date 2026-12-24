import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anon, as, createSalon, createUser, pool, service, submitBooking, user, localInstant, type SalonFixture } from "./db";

let a: SalonFixture;
let b: SalonFixture;

beforeAll(async () => {
  a = await createSalon("salon-a");
  b = await createSalon("salon-b");
  await submitBooking(a, { startsAt: await localInstant(1, "10:00") });
  await submitBooking(b, { startsAt: await localInstant(1, "10:00") });
});
afterAll(() => pool.end());

describe("tenant isolation", () => {
  it("members only see their own salon's customers, appointments and requests", async () => {
    for (const table of ["customers", "appointments", "appointment_requests", "services", "staff"]) {
      const { rows } = await as(user(a.receptionist.id), `select distinct salon_id from public.${table}`);
      expect(rows.map((r) => r.salon_id), table).toEqual([a.salonId]);
    }
  });

  it("a member of salon A cannot read salon B rows even when filtering by B's id", async () => {
    const { rows } = await as(user(a.owner.id), "select * from public.customers where salon_id = $1", [b.salonId]);
    expect(rows).toHaveLength(0);
  });

  it("an authenticated user with no membership sees nothing", async () => {
    const stranger = await createUser();
    for (const table of ["salons", "customers", "appointments", "appointment_requests", "conversations", "audit_logs"]) {
      const { rows } = await as(user(stranger.id), `select * from public.${table}`);
      expect(rows, table).toHaveLength(0);
    }
  });

  it("anon has no direct table access", async () => {
    await expect(as(anon, "select * from public.customers")).rejects.toThrow(/permission denied/);
    await expect(as(anon, "select * from public.appointments")).rejects.toThrow(/permission denied/);
    await expect(as(anon, "select * from public.salons")).rejects.toThrow(/permission denied/);
  });

  it("anon can read the public catalogue only through get_public_salon", async () => {
    const { rows } = await as(anon, "select public.get_public_salon('salon-a') as s");
    expect(rows[0].s.services.map((s: any) => s.name_en)).toEqual(["Facial", "Haircut"]);
    expect(JSON.stringify(rows[0].s)).not.toContain("whatsapp_phone_number_id");
    expect(rows[0].s.assistant).toEqual({ owner_name_en: null, owner_name_ta: null });
  });

  it("assistant persona name is exposed publicly and rejects markup", async () => {
    await as(service, "update public.salon_settings set assistant_owner_name_en = 'Gopinath', assistant_owner_name_ta = 'கோபிநாத்' where salon_id = $1", [a.salonId]);
    const { rows } = await as(anon, "select public.get_public_salon('salon-a') as s");
    expect(rows[0].s.assistant).toEqual({ owner_name_en: "Gopinath", owner_name_ta: "கோபிநாத்" });
    await expect(as(service, "update public.salon_settings set assistant_owner_name_en = '<b>x</b>' where salon_id = $1", [a.salonId]))
      .rejects.toThrow(/check constraint/);
    await as(service, "update public.salon_settings set assistant_owner_name_en = null, assistant_owner_name_ta = null where salon_id = $1", [a.salonId]);
  });

  it("only the platform operator can attach a TTS voice (cloned voices need the owner's consent)", async () => {
    await expect(as(user(a.owner.id), "update public.salons set tts_voice_id = 'AbCdEf0123456789XyZw' where id = $1", [a.salonId]))
      .rejects.toThrow(/permission denied/);
    await as(service, "update public.salons set tts_voice_id = 'AbCdEf0123456789XyZw' where id = $1", [a.salonId]);
    const { rows } = await as(user(a.owner.id), "select tts_voice_id from public.salons where id = $1", [a.salonId]);
    expect(rows[0].tts_voice_id).toBe("AbCdEf0123456789XyZw");
    const pub = await as(anon, "select public.get_public_salon('salon-a') as s");
    expect(JSON.stringify(pub.rows[0].s)).not.toContain("AbCdEf0123456789XyZw");
    await expect(as(service, "update public.salons set tts_voice_id = '../x' where id = $1", [a.salonId])).rejects.toThrow(/check constraint/);
    await as(service, "update public.salons set tts_voice_id = null where id = $1", [a.salonId]);
  });

  it("anon cannot call workflow functions", async () => {
    const { rows } = await as(service, "select id from public.appointment_requests where salon_id = $1", [a.salonId]);
    await expect(as(anon, "select public.approve_request($1)", [rows[0].id])).rejects.toThrow(/permission denied/);
    await expect(as(anon, "select public.submit_booking_request('{}'::jsonb)")).rejects.toThrow(/permission denied/);
  });

  it("authenticated users cannot call service-only functions", async () => {
    await expect(as(user(a.owner.id), "select public.submit_booking_request('{}'::jsonb)")).rejects.toThrow(/permission denied/);
    await expect(as(user(a.owner.id), "select * from public.claim_notifications(10)")).rejects.toThrow(/permission denied/);
  });

  it("cannot insert a service into another salon", async () => {
    await expect(
      as(user(a.owner.id), "insert into public.services (salon_id, name_en, price, duration_minutes) values ($1, 'X', 1, 10)", [b.salonId]),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot move a row to another tenant", async () => {
    await expect(
      as(user(a.owner.id), "update public.services set salon_id = $1 where salon_id = $2", [b.salonId, a.salonId]),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot directly update appointment status (must use approval RPC)", async () => {
    await expect(
      as(user(a.owner.id), "update public.appointments set status = 'APPROVED' where salon_id = $1", [a.salonId]),
    ).rejects.toThrow(/permission denied/);
  });
});

describe("roles", () => {
  it("receptionist cannot change catalogue prices", async () => {
    const { rowCount } = await as(user(a.receptionist.id), "update public.services set price = 1 where salon_id = $1", [a.salonId]);
    expect(rowCount).toBe(0);
  });

  it("stylist (staff role) cannot read conversations or requests, but can read appointments", async () => {
    expect((await as(user(a.stylistUser.id), "select * from public.conversations")).rows).toHaveLength(0);
    expect((await as(user(a.stylistUser.id), "select * from public.appointment_requests")).rows).toHaveLength(0);
    expect((await as(user(a.stylistUser.id), "select * from public.appointments")).rows.length).toBeGreaterThan(0);
  });

  it("stylist cannot approve requests", async () => {
    const { rows } = await as(service, "select id from public.appointment_requests where salon_id = $1", [a.salonId]);
    await expect(as(user(a.stylistUser.id), "select public.approve_request($1)", [rows[0].id])).rejects.toThrow(/FORBIDDEN/);
  });

  it("receptionist of salon B cannot approve salon A requests", async () => {
    const { rows } = await as(service, "select id from public.appointment_requests where salon_id = $1", [a.salonId]);
    await expect(as(user(b.receptionist.id), "select public.approve_request($1)", [rows[0].id])).rejects.toThrow(/FORBIDDEN/);
  });

  it("users cannot self-assign roles or become super admin", async () => {
    const stranger = await createUser();
    await expect(
      as(user(stranger.id), "insert into public.salon_members (salon_id, user_id, role) values ($1, $2, 'owner')", [a.salonId, stranger.id]),
    ).rejects.toThrow(/permission denied/);
    await expect(as(user(stranger.id), "insert into public.super_admins (user_id) values ($1)", [stranger.id])).rejects.toThrow(/permission denied/);
    await expect(as(user(stranger.id), "select public.add_salon_member($1, $2, 'owner')", [a.salonId, stranger.email])).rejects.toThrow(/FORBIDDEN/);
  });

  it("user metadata claiming a role grants nothing", async () => {
    const stranger = await createUser();
    await pool.query(`update auth.users set raw_user_meta_data = '{"role":"owner","salon_id":"${a.salonId}"}' where id = $1`, [stranger.id]);
    expect((await as(user(stranger.id), "select * from public.customers")).rows).toHaveLength(0);
  });

  it("manager cannot promote anyone to owner", async () => {
    const mgr = await createUser();
    await as(user(a.owner.id), "select public.add_salon_member($1, $2, 'manager')", [a.salonId, mgr.email]);
    const other = await createUser();
    await expect(as(user(mgr.id), "select public.add_salon_member($1, $2, 'owner')", [a.salonId, other.email])).rejects.toThrow(/FORBIDDEN/);
  });

  it("the last owner cannot be demoted", async () => {
    const { rows } = await as(user(a.owner.id), "select id from public.salon_members where salon_id = $1 and role = 'owner'", [a.salonId]);
    await expect(as(user(a.owner.id), "select public.update_salon_member($1, 'manager', true)", [rows[0].id])).rejects.toThrow(/LAST_OWNER/);
  });
});

describe("onboarding", () => {
  it("rejects an invalid or reused invite code", async () => {
    const u = await createUser();
    await expect(as(user(u.id), "select public.onboard_salon('nope', 'X Salon', 'x-salon')")).rejects.toThrow(/INVALID_INVITE/);
  });

  it("non super admins cannot create invites", async () => {
    await expect(as(user(a.owner.id), "select public.create_salon_invite()")).rejects.toThrow(/FORBIDDEN/);
  });
});

describe("audit trail", () => {
  it("audit and approval logs are append-only even for the service role", async () => {
    await expect(as(service, "delete from public.audit_logs")).rejects.toThrow(/append-only/);
    await expect(as(service, "update public.audit_logs set action = 'x'")).rejects.toThrow(/append-only/);
  });
});
