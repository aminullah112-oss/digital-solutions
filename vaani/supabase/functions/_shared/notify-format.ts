import type { Lang } from "./schemas.ts";
import { formatDateTime, formatMoney } from "./datetime.ts";

/** Customer-facing text for outbox notifications. Inputs come from appointment_payload(). */
export interface NotificationPayload {
  salon_name?: string; timezone?: string; service_en?: string; service_ta?: string; starts_at?: string;
  staff_name?: string | null; price?: number | string; currency?: string; customer_name?: string | null;
  request_type?: string; reason?: string | null; message?: string; proposed_starts_at?: string; note?: string | null; text?: string;
}

export function formatNotification(event: string, lang: Lang, p: NotificationPayload): string {
  const tz = p.timezone ?? "Asia/Kolkata";
  const svc = lang === "ta" ? p.service_ta ?? p.service_en ?? "" : p.service_en ?? "";
  const when = p.starts_at ? formatDateTime(p.starts_at, tz, lang) : "";
  const salon = p.salon_name ?? "";
  const price = p.price != null && p.currency ? formatMoney(Number(p.price), p.currency, lang) : "";
  const ta = lang === "ta";
  switch (event) {
    case "APPROVED":
      if (p.request_type === "RESCHEDULE") {
        return ta ? `✅ ${salon}: உங்கள் ${svc} நேரம் ${when}-க்கு மாற்றப்பட்டு உறுதிப்படுத்தப்பட்டது.` : `✅ ${salon}: your ${svc} has been moved to ${when} and is confirmed.`;
      }
      return ta
        ? `✅ ${salon}: உங்கள் ${svc} முன்பதிவு ${when}-க்கு உறுதிப்படுத்தப்பட்டது.${p.staff_name ? ` ஸ்டைலிஸ்ட்: ${p.staff_name}.` : ""}${price ? ` மதிப்பிடப்பட்ட கட்டணம்: ${price}.` : ""}`
        : `✅ ${salon}: your ${svc} appointment on ${when} is confirmed.${p.staff_name ? ` Stylist: ${p.staff_name}.` : ""}${price ? ` Estimated price: ${price}.` : ""}`;
    case "REJECTED":
      if (p.request_type === "RESCHEDULE") return ta ? `${salon}: நேர மாற்றம் சாத்தியமில்லை. உங்கள் பழைய நேரம் (${when}) தொடர்கிறது.` : `${salon}: we couldn't move your appointment. Your original time (${when}) still stands.`;
      if (p.request_type === "CANCELLATION") return ta ? `${salon}: உங்கள் ரத்து கோரிக்கை பற்றி எங்கள் குழு உங்களைத் தொடர்பு கொள்ளும்.` : `${salon}: our team will contact you about your cancellation request.`;
      return ta
        ? `${salon}: மன்னிக்கவும், ${when} ${svc} கோரிக்கையை ஏற்க முடியவில்லை.${p.reason ? ` காரணம்: ${p.reason}.` : ""} வேறு நேரம் தேர்வு செய்ய பதில் அனுப்புங்கள்.`
        : `${salon}: sorry, we can't accept your ${svc} request for ${when}.${p.reason ? ` Reason: ${p.reason}.` : ""} Reply to pick another time.`;
    case "CANCELLED":
      return ta ? `${salon}: உங்கள் ${svc} (${when}) முன்பதிவு ரத்து செய்யப்பட்டது.${p.reason ? ` ${p.reason}` : ""}` : `${salon}: your ${svc} appointment on ${when} has been cancelled.${p.reason ? ` ${p.reason}` : ""}`;
    case "ALTERNATIVE_SUGGESTED": {
      const alt = p.proposed_starts_at ? formatDateTime(p.proposed_starts_at, tz, lang) : "";
      return ta
        ? `${salon}: ${when} நேரம் கிடைக்கவில்லை. ${alt} உங்களுக்கு சரியா?${p.note ? ` (${p.note})` : ""} சரி / இல்லை என பதில் அனுப்புங்கள்.`
        : `${salon}: ${when} isn't available. Would ${alt} work for you?${p.note ? ` (${p.note})` : ""} Reply yes or no.`;
    }
    case "INFO_REQUESTED":
      return ta ? `${salon}: உங்கள் ${svc} கோரிக்கை பற்றி: ${p.message}` : `${salon} about your ${svc} request: ${p.message}`;
    case "REMINDER":
      return ta ? `⏰ நினைவூட்டல்: ${salon}-ல் உங்கள் ${svc} ${when}.` : `⏰ Reminder: your ${svc} at ${salon} is on ${when}.`;
    case "STAFF_MESSAGE":
      return p.text ?? "";
    default:
      return "";
  }
}

/** Parameters for Meta templates (used outside the 24h window). Keep in sync with docs/api/whatsapp-templates.md. */
export function templateParams(event: string, lang: Lang, p: NotificationPayload): string[] {
  const tz = p.timezone ?? "Asia/Kolkata";
  const svc = lang === "ta" ? p.service_ta ?? p.service_en ?? "" : p.service_en ?? "";
  const when = p.starts_at ? formatDateTime(p.starts_at, tz, lang) : "";
  if (event === "ALTERNATIVE_SUGGESTED") return [p.salon_name ?? "", svc, p.proposed_starts_at ? formatDateTime(p.proposed_starts_at, tz, lang) : ""];
  return [p.salon_name ?? "", svc, when];
}
