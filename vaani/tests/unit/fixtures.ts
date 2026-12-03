import { zonedToUtc, addDays, localDate } from "@shared/datetime.ts";
import type { EnginePorts, CustomerAppointment } from "@shared/engine.ts";
import type { SalonContext, Slot } from "@shared/schemas.ts";

export const HAIRCUT = "11111111-1111-4111-8111-111111111111";
export const FACIAL = "22222222-2222-4222-8222-222222222222";
export const BEARD = "33333333-3333-4333-8333-333333333333";

export const salon: SalonContext = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Glow Salon",
  timezone: "Asia/Kolkata",
  currency: "INR",
  phone: "+914412345678",
  address: "12 Anna Salai, Chennai",
  hours: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens_at: "09:00:00", closes_at: "20:00:00" })),
  services: [
    { id: HAIRCUT, name_en: "Haircut", name_ta: "ஹேர் கட்", price: 300, promo_price: null, duration_minutes: 30, aliases: [] },
    { id: FACIAL, name_en: "Facial", name_ta: "ஃபேஷியல்", price: 1200, promo_price: 999, duration_minutes: 60, aliases: [] },
    { id: BEARD, name_en: "Beard Trim", name_ta: "தாடி டிரிம்", price: 150, promo_price: null, duration_minutes: 15, aliases: [] },
  ],
};

// 2026-12-03 10:00 IST (Thursday)
export const NOW = new Date("2026-12-03T04:30:00Z");
export const TODAY = localDate(salon.timezone, NOW);
export const TOMORROW = addDays(TODAY, 1);

/** In-memory stand-in for the database ports: every half hour 09:00-19:30 except `taken`. */
export function memoryPorts(opts: { taken?: string[]; appointments?: CustomerAppointment[]; failSubmit?: string } = {}) {
  const calls: { submit: any[]; change: any[]; handoff: string[]; alt: string[] } = { submit: [], change: [], handoff: [], alt: [] };
  const ports: EnginePorts = {
    async getSlots(_svc, date) {
      const out: Slot[] = [];
      for (let h = 9; h < 20; h++) {
        for (const m of [0, 30]) {
          const hhmm = `${String(h).padStart(2, "0")}:${m === 0 ? "00" : "30"}`;
          if (opts.taken?.includes(`${date} ${hhmm}`)) continue;
          const start = zonedToUtc(date, hhmm, salon.timezone);
          out.push({ starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 30 * 60000).toISOString() });
        }
      }
      return out;
    },
    async submitBooking(i) {
      if (opts.failSubmit) throw new Error(opts.failSubmit);
      calls.submit.push(i);
      return { request_id: "99999999-9999-4999-8999-999999999999", appointment_id: "88888888-8888-4888-8888-888888888888" };
    },
    async findAppointments() { return opts.appointments ?? []; },
    async submitChange(i) { calls.change.push(i); return { status: "PENDING_APPROVAL", request_id: "77777777-7777-4777-8777-777777777777" }; },
    async requestHandoff(reason) { calls.handoff.push(reason); },
    async acceptAlternative(id) { calls.alt.push(id); },
  };
  return { ports, calls };
}
