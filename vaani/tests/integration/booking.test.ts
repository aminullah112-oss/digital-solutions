import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { as, createSalon, pool, root, service, submitBooking, user, localInstant, type SalonFixture } from "./db";

let s: SalonFixture;
afterAll(() => pool.end());
beforeAll(async () => {
  s = await createSalon("booking-salon", 2);
});

const slots = async (f: SalonFixture, day = 1, serviceId = f.haircutId) =>
  (await as(service, "select starts_at from public.get_available_slots($1, $2, ((now() at time zone 'Asia/Kolkata')::date + $3::int))",
    [f.salonId, serviceId, day])).rows.map((r) => (r.starts_at as Date).toISOString());

describe("availability", () => {
  it("lists slots inside working hours only", async () => {
    const list = await slots(s);
    expect(list).toContain(await localInstant(1, "09:00"));
    expect(list).toContain(await localInstant(1, "19:30"));
    expect(list).not.toContain(await localInstant(1, "19:45")); // 30-min service would end after close
    expect(list).not.toContain(await localInstant(1, "08:45"));
  });

  it("respects breaks modelled as split working hours", async () => {
    const f = await createSalon("break-salon");
    await as(user(f.owner.id), "delete from public.salon_working_hours where salon_id = $1", [f.salonId]);
    await as(user(f.owner.id), `insert into public.salon_working_hours (salon_id, weekday, opens_at, closes_at)
      select $1, d, t.o::time, t.c::time from generate_series(0,6) d, (values ('09:00','13:00'), ('14:00','20:00')) t(o,c)`, [f.salonId]);
    const list = await slots(f);
    expect(list).toContain(await localInstant(1, "12:30"));
    expect(list).not.toContain(await localInstant(1, "13:00"));
    expect(list).not.toContain(await localInstant(1, "12:45"));
    expect(list).toContain(await localInstant(1, "14:00"));
  });

  it("returns nothing on a full-day closure (holiday)", async () => {
    const f = await createSalon("holiday-salon");
    await as(user(f.owner.id), `insert into public.salon_closures (salon_id, closed_on, reason)
      values ($1, (now() at time zone 'Asia/Kolkata')::date + 2, 'Pongal')`, [f.salonId]);
    expect(await slots(f, 2)).toHaveLength(0);
    expect((await slots(f, 1)).length).toBeGreaterThan(0);
  });

  it("excludes staff time off", async () => {
    const f = await createSalon("timeoff-salon", 1);
    await as(user(f.owner.id), `insert into public.staff_time_off (salon_id, staff_id, starts_at, ends_at) values ($1, $2, $3, $4)`,
      [f.salonId, f.staffIds[0], await localInstant(1, "09:00"), await localInstant(1, "12:00")]);
    const list = await slots(f);
    expect(list).not.toContain(await localInstant(1, "11:30"));
    expect(list).toContain(await localInstant(1, "12:00"));
  });

  it("an unexpired pending hold consumes capacity; an expired one does not", async () => {
    const f = await createSalon("hold-salon", 1);
    const t = await localInstant(1, "15:00");
    const r = await submitBooking(f, { startsAt: t });
    expect(await slots(f)).not.toContain(t);
    await root("update public.appointments set hold_expires_at = now() - interval '1 minute' where id = $1", [r.appointment_id]);
    expect(await slots(f)).toContain(t);
  });

  it("rejects requests inside the minimum lead time", async () => {
    await expect(submitBooking(s, { startsAt: new Date(Date.now() + 10 * 60_000).toISOString() })).rejects.toThrow(/TOO_SOON|SLOT_UNAVAILABLE/);
  });
});

describe("submission", () => {
  it("creates a PENDING_APPROVAL appointment and request, never an approved one", async () => {
    const r = await submitBooking(s, { startsAt: await localInstant(2, "10:00") });
    expect(r.status).toBe("PENDING_APPROVAL");
    const { rows } = await root("select status, staff_id, price_quoted from public.appointments where id = $1", [r.appointment_id]);
    expect(rows[0]).toMatchObject({ status: "PENDING_APPROVAL", staff_id: null, price_quoted: "300.00" });
    const n = await root("select event, channel from public.notifications where request_id = $1", [r.request_id]);
    expect(n.rows).toEqual([{ event: "APPROVAL_REQUIRED", channel: "DASHBOARD" }]);
  });

  it("is idempotent per idempotency key", async () => {
    const key = randomUUID();
    const t = await localInstant(2, "11:00");
    const first = await submitBooking(s, { startsAt: t, key });
    const second = await submitBooking(s, { startsAt: t, key });
    expect(second.duplicate).toBe(true);
    expect(second.request_id).toBe(first.request_id);
    const { rows } = await root("select count(*)::int c from public.appointment_requests where idempotency_key = $1", [key]);
    expect(rows[0].c).toBe(1);
  });

  it("reuses the customer record for the same phone number", async () => {
    await submitBooking(s, { startsAt: await localInstant(3, "10:00"), phone: "+919811111111" });
    await submitBooking(s, { startsAt: await localInstant(4, "10:00"), phone: "+919811111111" });
    const { rows } = await root("select count(*)::int c from public.customers where salon_id = $1 and phone_e164 = '+919811111111'", [s.salonId]);
    expect(rows[0].c).toBe(1);
  });

  it("uses the promotional price when valid", async () => {
    await as(user(s.owner.id), "update public.services set promo_price = 250 where id = $1", [s.haircutId]);
    const r = await submitBooking(s, { startsAt: await localInstant(5, "10:00") });
    const { rows } = await root("select price_quoted from public.appointments where id = $1", [r.appointment_id]);
    expect(rows[0].price_quoted).toBe("250.00");
    await as(user(s.owner.id), "update public.services set promo_price = null where id = $1", [s.haircutId]);
  });
});

describe("approval workflow", () => {
  it("receptionist approves: status APPROVED, staff assigned, audit + approval log + customer notification", async () => {
    const r = await submitBooking(s, { startsAt: await localInstant(6, "10:00"), channel: "WHATSAPP" });
    const { rows } = await as(user(s.receptionist.id), "select public.approve_request($1) as res", [r.request_id]);
    expect(rows[0].res.appointment_status).toBe("APPROVED");
    const appt = (await root("select * from public.appointments where id = $1", [r.appointment_id])).rows[0];
    expect(appt.status).toBe("APPROVED");
    expect(appt.staff_id).toBeTruthy();
    expect(appt.approved_by).toBe(s.receptionist.id);
    const log = await root("select action, actor_role from public.approval_logs where request_id = $1", [r.request_id]);
    expect(log.rows).toEqual([{ action: "APPROVE", actor_role: "receptionist" }]);
    const audit = await root("select action from public.audit_logs where entity_id = $1", [r.request_id]);
    expect(audit.rows.map((x) => x.action)).toEqual(expect.arrayContaining(["request.submitted", "request.approved"]));
    const n = await root("select event, channel, recipient from public.notifications where request_id = $1 and event = 'APPROVED'", [r.request_id]);
    expect(n.rows).toEqual([{ event: "APPROVED", channel: "WHATSAPP", recipient: "919876543210" }]);
  });

  it("cannot approve the same request twice (and only one notification exists)", async () => {
    const r = await submitBooking(s, { startsAt: await localInstant(6, "12:00"), channel: "WHATSAPP" });
    await as(user(s.receptionist.id), "select public.approve_request($1)", [r.request_id]);
    await expect(as(user(s.owner.id), "select public.approve_request($1)", [r.request_id])).rejects.toThrow(/REQUEST_NOT_PENDING/);
    const n = await root("select count(*)::int c from public.notifications where request_id = $1 and event = 'APPROVED'", [r.request_id]);
    expect(n.rows[0].c).toBe(1);
  });

  it("rejection marks the appointment REJECTED and notifies the customer on the web channel", async () => {
    const r = await submitBooking(s, { startsAt: await localInstant(6, "14:00") });
    await as(user(s.receptionist.id), "select public.reject_request($1, 'Fully booked')", [r.request_id]);
    const appt = (await root("select status from public.appointments where id = $1", [r.appointment_id])).rows[0];
    expect(appt.status).toBe("REJECTED");
    const log = await root("select action, note from public.approval_logs where request_id = $1", [r.request_id]);
    expect(log.rows).toEqual([{ action: "REJECT", note: "Fully booked" }]);
  });

  it("prevents double booking the same stylist (exclusion constraint)", async () => {
    const t = await localInstant(7, "10:00");
    const r1 = await submitBooking(s, { startsAt: t, phone: "+919800000001" });
    const r2 = await submitBooking(s, { startsAt: t, phone: "+919800000002" });
    await as(user(s.receptionist.id), "select public.approve_request($1, $2)", [r1.request_id, s.staffIds[0]]);
    await expect(
      as(user(s.receptionist.id), "select public.approve_request($1, $2)", [r2.request_id, s.staffIds[0]]),
    ).rejects.toThrow(/SLOT_CONFLICT/);
    // A different stylist is fine.
    await as(user(s.receptionist.id), "select public.approve_request($1, $2)", [r2.request_id, s.staffIds[1]]);
  });

  it("concurrent approvals of overlapping requests for one stylist: exactly one wins", async () => {
    const t = await localInstant(8, "10:00");
    const t2 = await localInstant(8, "10:15");
    const r1 = await submitBooking(s, { startsAt: t, phone: "+919800000003" });
    const r2 = await submitBooking(s, { startsAt: t2, phone: "+919800000004" });
    const results = await Promise.allSettled([
      as(user(s.receptionist.id), "select public.approve_request($1, $2)", [r1.request_id, s.staffIds[0]]),
      as(user(s.owner.id), "select public.approve_request($1, $2)", [r2.request_id, s.staffIds[0]]),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(String((results.find((x) => x.status === "rejected") as PromiseRejectedResult).reason)).toMatch(/SLOT_CONFLICT/);
  });

  it("full capacity: a third request at the same time is refused at submission", async () => {
    const t = await localInstant(9, "10:00");
    await submitBooking(s, { startsAt: t, phone: "+919800000005" });
    await submitBooking(s, { startsAt: t, phone: "+919800000006" });
    await expect(submitBooking(s, { startsAt: t, phone: "+919800000007" })).rejects.toThrow(/SLOT_UNAVAILABLE/);
  });

  it("suggest alternative -> customer accepts -> back to approval queue (not auto-approved)", async () => {
    const r = await submitBooking(s, { startsAt: await localInstant(10, "10:00"), phone: "+919800000008" });
    const alt = await localInstant(10, "16:00");
    await as(user(s.receptionist.id), "select public.suggest_alternative($1, $2, 'Morning is full')", [r.request_id, alt]);
    let req = (await root("select status, proposed_starts_at from public.appointment_requests where id = $1", [r.request_id])).rows[0];
    expect(req.status).toBe("ALTERNATIVE_SUGGESTED");
    await as(service, "select public.accept_alternative($1, null)", [r.request_id]);
    req = (await root("select status from public.appointment_requests where id = $1", [r.request_id])).rows[0];
    expect(req.status).toBe("PENDING_APPROVAL");
    const appt = (await root("select status, starts_at from public.appointments where id = $1", [r.appointment_id])).rows[0];
    expect(appt.status).toBe("PENDING_APPROVAL");
    expect((appt.starts_at as Date).toISOString()).toBe(alt);
  });

  it("request more info keeps the request in the queue and notifies the customer", async () => {
    const r = await submitBooking(s, { startsAt: await localInstant(11, "10:00"), phone: "+919800000009", channel: "WHATSAPP" });
    await as(user(s.receptionist.id), "select public.request_more_info($1, 'Short or long hair?')", [r.request_id]);
    const req = (await root("select status from public.appointment_requests where id = $1", [r.request_id])).rows[0];
    expect(req.status).toBe("NEEDS_INFO");
    const n = await root("select event, payload->>'message' m from public.notifications where request_id = $1 and event = 'INFO_REQUESTED'", [r.request_id]);
    expect(n.rows).toEqual([{ event: "INFO_REQUESTED", m: "Short or long hair?" }]);
  });
});

describe("reschedule and cancellation", () => {
  async function approved(day: number, phone: string) {
    const r = await submitBooking(s, { startsAt: await localInstant(day, "10:00"), phone });
    await as(user(s.receptionist.id), "select public.approve_request($1, $2)", [r.request_id, s.staffIds[0]]);
    const c = (await root("select customer_id from public.appointments where id = $1", [r.appointment_id])).rows[0];
    return { ...r, customerId: c.customer_id as string };
  }

  it("reschedule holds the old slot until approved, then moves it", async () => {
    const a = await approved(12, "+919800000010");
    const newStart = await localInstant(12, "17:00");
    const { rows } = await as(service, "select public.submit_change_request($1::jsonb) r", [JSON.stringify({
      salon_id: s.salonId, appointment_id: a.appointment_id, customer_id: a.customerId, type: "RESCHEDULE",
      requested_starts_at: newStart, channel: "WHATSAPP", language: "en", idempotency_key: randomUUID(),
    })]);
    let appt = (await root("select status from public.appointments where id = $1", [a.appointment_id])).rows[0];
    expect(appt.status).toBe("RESCHEDULE_REQUESTED");
    await as(user(s.receptionist.id), "select public.approve_request($1)", [rows[0].r.request_id]);
    appt = (await root("select status, starts_at from public.appointments where id = $1", [a.appointment_id])).rows[0];
    expect(appt.status).toBe("APPROVED");
    expect((appt.starts_at as Date).toISOString()).toBe(newStart);
  });

  it("cancellation of an approved appointment requires approval", async () => {
    const a = await approved(13, "+919800000011");
    const { rows } = await as(service, "select public.submit_change_request($1::jsonb) r", [JSON.stringify({
      salon_id: s.salonId, appointment_id: a.appointment_id, customer_id: a.customerId, type: "CANCELLATION",
      channel: "WEB_CHAT", language: "ta", idempotency_key: randomUUID(),
    })]);
    expect((await root("select status from public.appointments where id = $1", [a.appointment_id])).rows[0].status).toBe("APPROVED");
    await as(user(s.receptionist.id), "select public.approve_request($1)", [rows[0].r.request_id]);
    expect((await root("select status from public.appointments where id = $1", [a.appointment_id])).rows[0].status).toBe("CANCELLED");
  });

  it("a customer cannot change someone else's appointment", async () => {
    const a = await approved(14, "+919800000012");
    const other = (await root("select id from public.customers where salon_id = $1 and id <> $2 limit 1", [s.salonId, a.customerId])).rows[0];
    await expect(as(service, "select public.submit_change_request($1::jsonb)", [JSON.stringify({
      salon_id: s.salonId, appointment_id: a.appointment_id, customer_id: other.id, type: "CANCELLATION",
      channel: "WEB_CHAT", idempotency_key: randomUUID(),
    })])).rejects.toThrow(/APPOINTMENT_NOT_FOUND/);
  });

  it("completing records actual revenue", async () => {
    const a = await approved(15, "+919800000013");
    await as(user(s.receptionist.id), "select public.set_appointment_outcome($1, 'COMPLETED', 350)", [a.appointment_id]);
    const appt = (await root("select status, price_final from public.appointments where id = $1", [a.appointment_id])).rows[0];
    expect(appt).toEqual({ status: "COMPLETED", price_final: "350.00" });
  });
});

describe("notifications outbox", () => {
  it("claim is exclusive and completion is idempotent", async () => {
    const r = await submitBooking(s, { startsAt: await localInstant(16, "10:00"), phone: "+919800000014", channel: "WHATSAPP" });
    await as(user(s.receptionist.id), "select public.approve_request($1)", [r.request_id]);
    const [c1, c2] = await Promise.all([
      as(service, "select * from public.claim_notifications(100)"),
      as(service, "select * from public.claim_notifications(100)"),
    ]);
    const ids = [...c1.rows, ...c2.rows].map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length); // no notification claimed twice
    const mine = [...c1.rows, ...c2.rows].find((x) => x.request_id === r.request_id);
    expect(mine).toBeTruthy();
    await as(service, "select public.complete_notification($1, true, 'wamid.1')", [mine.id]);
    await as(service, "select public.complete_notification($1, false, null, 'late error')", [mine.id]);
    const n = (await root("select status, provider_message_id from public.notifications where id = $1", [mine.id])).rows[0];
    expect(n).toEqual({ status: "SENT", provider_message_id: "wamid.1" });
  });

  it("failed sends retry with backoff, then fail permanently", async () => {
    const r = await submitBooking(s, { startsAt: await localInstant(17, "10:00"), phone: "+919800000015", channel: "WHATSAPP" });
    await as(user(s.receptionist.id), "select public.reject_request($1, 'x')", [r.request_id]);
    const id = (await root("select id from public.notifications where request_id = $1 and event = 'REJECTED'", [r.request_id])).rows[0].id;
    await root("update public.notifications set status = 'SENDING', attempts = 1 where id = $1", [id]);
    await as(service, "select public.complete_notification($1, false, null, 'timeout')", [id]);
    expect((await root("select status from public.notifications where id = $1", [id])).rows[0].status).toBe("PENDING");
    await root("update public.notifications set status = 'SENDING', attempts = 5 where id = $1", [id]);
    await as(service, "select public.complete_notification($1, false, null, 'timeout')", [id]);
    expect((await root("select status from public.notifications where id = $1", [id])).rows[0].status).toBe("FAILED");
  });

  it("front desk can re-queue a FAILED notification; stylists cannot; non-failed is refused", async () => {
    const r = await submitBooking(s, { startsAt: await localInstant(22, "10:00"), phone: "+919800000022", channel: "WHATSAPP" });
    await as(user(s.receptionist.id), "select public.reject_request($1, 'x')", [r.request_id]);
    const id = (await root("select id from public.notifications where request_id = $1 and event = 'REJECTED'", [r.request_id])).rows[0].id;
    await expect(as(user(s.receptionist.id), "select public.retry_notification($1)", [id])).rejects.toThrow(/NOT_FAILED/);
    await root("update public.notifications set status = 'FAILED', attempts = 5, last_error = 'boom' where id = $1", [id]);
    await expect(as(user(s.stylistUser.id), "select public.retry_notification($1)", [id])).rejects.toThrow(/FORBIDDEN/);
    await as(user(s.receptionist.id), "select public.retry_notification($1)", [id]);
    const n = (await root("select status, attempts from public.notifications where id = $1", [id])).rows[0];
    expect(n).toEqual({ status: "PENDING", attempts: 0 });
    const audit = await root("select 1 from public.audit_logs where entity_id = $1 and action = 'notification.retry'", [id]);
    expect(audit.rowCount).toBe(1);
  });

  it("marks dashboard alerts read only for the caller's salon", async () => {
    const other = await createSalon("other-read-salon");
    await submitBooking(s, { startsAt: await localInstant(19, "10:00"), phone: "+919800000017", channel: "WHATSAPP" });
    await submitBooking(other, { startsAt: await localInstant(19, "10:00"), phone: "+919800000018", channel: "WHATSAPP" });
    const n = (await as(user(s.receptionist.id), "select public.mark_dashboard_notifications_read($1) n", [s.salonId])).rows[0].n;
    expect(n).toBeGreaterThan(0);
    const unreadOther = await root("select count(*)::int c from public.notifications where salon_id = $1 and channel = 'DASHBOARD' and read_at is null", [other.salonId]);
    expect(unreadOther.rows[0].c).toBeGreaterThan(0);
    await expect(as(user(s.receptionist.id), "select public.mark_dashboard_notifications_read($1)", [other.salonId])).rejects.toThrow(/FORBIDDEN/);
  });
});

describe("analytics and privacy", () => {
  it("analytics separates actual and estimated revenue", async () => {
    const { rows } = await as(user(s.owner.id), "select public.analytics_summary($1, now() - interval '1 day', now() + interval '40 days') a", [s.salonId]);
    const a = rows[0].a;
    expect(Number(a.revenue_actual)).toBe(350);
    expect(Number(a.revenue_estimated)).toBeGreaterThan(0);
    expect(a.approval_rate).not.toBeNull();
  });

  it("stylists cannot read analytics", async () => {
    await expect(as(user(s.stylistUser.id), "select public.analytics_summary($1, now(), now())", [s.salonId])).rejects.toThrow(/FORBIDDEN/);
  });

  it("erasure removes personal data but keeps anonymised appointments", async () => {
    const r = await submitBooking(s, { startsAt: await localInstant(18, "10:00"), phone: "+919800000016" });
    const cid = (await root("select customer_id from public.appointments where id = $1", [r.appointment_id])).rows[0].customer_id;
    const exp = await as(user(s.owner.id), "select public.export_customer_data($1) e", [cid]);
    expect(exp.rows[0].e.customer.phone_e164).toBe("+919800000016");
    await expect(as(user(s.receptionist.id), "select public.erase_customer($1)", [cid])).rejects.toThrow(/FORBIDDEN/);
    const conv = (await root(`insert into public.conversations (salon_id, customer_id, channel, wa_id) values ($1, $2, 'WHATSAPP', '919800000016') returning id`, [s.salonId, cid])).rows[0].id;
    const path = `${s.salonId}/${conv}/note.ogg`;
    await root(`insert into public.conversation_messages (salon_id, conversation_id, direction, sender, content, modality, media_path)
      values ($1, $2, 'IN', 'CUSTOMER', 'naalai haircut', 'VOICE', $3)`, [s.salonId, conv, path]);
    const erased = await as(user(s.owner.id), "select public.erase_customer($1) paths", [cid]);
    expect(erased.rows[0].paths).toEqual([path]); // the dashboard deletes these files from Storage
    const msg = (await root("select content, media_path from public.conversation_messages where conversation_id = $1", [conv])).rows[0];
    expect(msg).toEqual({ content: "[erased]", media_path: null });
    const c = (await root("select full_name, phone_e164, deleted_at from public.customers where id = $1", [cid])).rows[0];
    expect(c.full_name).toBeNull();
    expect(c.phone_e164).toBeNull();
    expect(c.deleted_at).not.toBeNull();
    expect((await root("select count(*)::int n from public.appointments where id = $1", [r.appointment_id])).rows[0].n).toBe(1);
  });
});

describe("approval screen availability check", () => {
  it("reports the requested time as available despite the request's own hold", async () => {
    const f = await createSalon("avail-check", 1);
    const r = await submitBooking(f, { startsAt: await localInstant(3, "11:00") });
    const { rows } = await as(user(f.receptionist.id), "select public.check_request_availability($1) c", [r.request_id]);
    expect(rows[0].c.available).toBe(true);
    expect(rows[0].c.suggested_staff_id).toBe(f.staffIds[0]);
    await expect(as(user(f.stylistUser.id), "select public.check_request_availability($1)", [r.request_id])).rejects.toThrow(/FORBIDDEN/);
  });
});
