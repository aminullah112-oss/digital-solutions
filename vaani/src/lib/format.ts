export function fmtDateTime(iso: string | null | undefined, tz: string) {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}
export function fmtTime(iso: string, tz: string) {
  return new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}
export function fmtDate(iso: string, tz: string) {
  return new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(new Date(iso));
}
export function fmtMoney(v: number | string | null | undefined, currency = "INR") {
  if (v == null) return "—";
  return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(Number(v));
}
export function fmtRelative(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
/** Salon-local date (YYYY-MM-DD) for "now" or an instant. */
export function localISODate(tz: string, at = new Date()) {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  return p;
}
/** UTC instant for a salon-local date + time. */
export { zonedToUtc } from "@shared/datetime.ts";
export const CHANNEL_LABEL: Record<string, string> = { WEB_CHAT: "Website chat", WEB_VOICE: "Website voice", WHATSAPP: "WhatsApp", STAFF: "Front desk" };
export const LANG_LABEL: Record<string, string> = { ta: "Tamil", en: "English" };
/** Add days to a YYYY-MM-DD calendar date (no timezone involved). */
export function addDaysISO(date: string, days: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
