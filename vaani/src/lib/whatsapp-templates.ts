/**
 * Customer notification events that may need an approved WhatsApp template (sent outside the 24-hour window).
 * Keys must match `public.notification_event` and the events the database actually emits; a unit test checks both.
 * Approved reschedules are sent as APPROVED (payload.request_type = "RESCHEDULE"), so there is no separate event.
 */
export const TEMPLATE_EVENTS = [
  { event: "APPROVED", label: "Booking confirmed", suggested: "vaani_approved" },
  { event: "REJECTED", label: "Booking declined", suggested: "vaani_rejected" },
  { event: "ALTERNATIVE_SUGGESTED", label: "Another time suggested", suggested: "vaani_alternative" },
  { event: "INFO_REQUESTED", label: "Salon asked a question", suggested: "vaani_info" },
  { event: "CANCELLED", label: "Booking cancelled", suggested: "vaani_cancelled" },
  { event: "REMINDER", label: "Appointment reminder", suggested: "vaani_reminder" },
] as const;

export type TemplateEvent = (typeof TEMPLATE_EVENTS)[number]["event"];
