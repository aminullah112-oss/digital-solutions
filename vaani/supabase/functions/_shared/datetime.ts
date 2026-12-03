import type { Lang } from "./schemas.ts";

function partsIn(tz: string, ms: number) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short",
  });
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return p;
}

/** Offset of `tz` from UTC at instant `ms`, in minutes (Asia/Kolkata => 330). */
export function tzOffsetMinutes(tz: string, ms: number): number {
  const p = partsIn(tz, ms);
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/** Salon-local calendar date (YYYY-MM-DD) for an instant. */
export function localDate(tz: string, at: Date = new Date()): string {
  const p = partsIn(tz, at.getTime());
  return `${p.year}-${p.month}-${p.day}`;
}

export function localTime(tz: string, at: Date): string {
  const p = partsIn(tz, at.getTime());
  return `${p.hour}:${p.minute}`;
}

/** 0 = Sunday, for a YYYY-MM-DD date. */
export function weekdayOf(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Converts a salon-local wall time to a UTC instant (handles DST zones correctly). */
export function zonedToUtc(isoDate: string, hhmm: string, tz: string): Date {
  const [y, m, d] = isoDate.split("-").map(Number);
  const [h, mi] = hhmm.split(":").map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const off1 = tzOffsetMinutes(tz, guess);
  let t = guess - off1 * 60000;
  const off2 = tzOffsetMinutes(tz, t);
  if (off2 !== off1) t = guess - off2 * 60000;
  return new Date(t);
}

const LOCALE: Record<Lang, string> = { ta: "ta-IN", en: "en-IN" };

export function formatDateTime(iso: string | Date, tz: string, lang: Lang): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return new Intl.DateTimeFormat(LOCALE[lang], {
    timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true,
  }).format(d);
}

export function formatTime(iso: string | Date, tz: string, lang: Lang): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  return new Intl.DateTimeFormat(LOCALE[lang], { timeZone: tz, hour: "numeric", minute: "2-digit", hour12: true }).format(d);
}

export function formatDate(isoDate: string, lang: Lang): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return new Intl.DateTimeFormat(LOCALE[lang], { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" })
    .format(new Date(Date.UTC(y, m - 1, d)));
}

export function formatMoney(amount: number, currency: string, lang: Lang): string {
  return new Intl.NumberFormat(LOCALE[lang], { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
}
