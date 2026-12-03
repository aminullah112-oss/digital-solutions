// Hand-maintained row types for the tables the UI reads. Regenerate with
// `supabase gen types typescript` once a project is linked, and replace this file.
export type Role = "owner" | "manager" | "receptionist" | "staff";
export type Lang = "ta" | "en";
export type Channel = "WEB_CHAT" | "WEB_VOICE" | "WHATSAPP" | "STAFF";

export interface MySalon { salon_id: string; name: string; slug: string; timezone: string; role: Role }

export interface Service {
  id: string; salon_id: string; category_id: string | null; name_en: string; name_ta: string | null;
  description_en: string | null; description_ta: string | null; aliases: string[]; price: number; promo_price: number | null;
  promo_valid_until: string | null; duration_minutes: number; is_active: boolean; deleted_at: string | null;
}
export interface Staff { id: string; salon_id: string; display_name: string; phone: string | null; is_active: boolean; user_id: string | null; deleted_at: string | null }
export interface Customer {
  id: string; salon_id: string; full_name: string | null; phone_e164: string | null; preferred_language: Lang | null;
  notes: string | null; first_channel: Channel | null; created_at: string;
}
export interface Appointment {
  id: string; salon_id: string; customer_id: string; service_id: string; staff_id: string | null; starts_at: string; ends_at: string;
  status: string; channel: Channel; language: Lang; price_quoted: number; price_final: number | null; customer_notes: string | null;
  conversation_id: string | null; created_at: string;
}
export interface AppointmentRequest {
  id: string; salon_id: string; type: "NEW_BOOKING" | "RESCHEDULE" | "CANCELLATION" | "DISCOUNT"; status: string;
  appointment_id: string; customer_id: string; conversation_id: string | null; channel: Channel; language: Lang;
  requested_starts_at: string | null; proposed_starts_at: string | null; summary: string | null; details: Record<string, unknown>;
  created_at: string; decision_note: string | null;
}
export interface Conversation {
  id: string; salon_id: string; customer_id: string | null; channel: Channel; language: Lang | null; mode: "AI" | "HUMAN";
  handoff_reason: string | null; handoff_at: string | null; wa_id: string | null; last_message_at: string; created_at: string; summary: string | null;
}
export interface ConversationMessage {
  id: string; conversation_id: string; direction: "IN" | "OUT"; sender: "CUSTOMER" | "AI" | "STAFF" | "SYSTEM";
  content: string; language: Lang | null; modality: "TEXT" | "VOICE"; intent: string | null; extraction: Record<string, unknown> | null; created_at: string;
}
export interface NotificationRow {
  id: string; event: string; channel: string; status: string; attempts: number; last_error: string | null; recipient: string | null;
  created_at: string; sent_at: string | null; request_id: string | null; appointment_id: string | null; conversation_id: string | null;
}
