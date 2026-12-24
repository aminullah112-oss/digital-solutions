import { z } from "zod";

export const LANGS = ["ta", "en"] as const;
export type Lang = (typeof LANGS)[number];

export const INTENTS = [
  "BOOK_APPOINTMENT",
  "CHECK_AVAILABILITY",
  "SERVICE_PRICE",
  "RESCHEDULE_APPOINTMENT",
  "CANCEL_APPOINTMENT",
  "APPOINTMENT_STATUS",
  "GENERAL_ENQUIRY",
  "HUMAN_HANDOFF",
] as const;
export type Intent = (typeof INTENTS)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const e164 = z.string().regex(/^\+[1-9]\d{7,14}$/);

/** Raw signal from one customer message (rules or LLM). Every field optional; nothing trusted yet. */
export const TurnSignalSchema = z.object({
  intent: z.enum(INTENTS).nullish(),
  language: z.enum(LANGS).nullish(),
  customer_name: z.string().trim().min(1).max(80).nullish(),
  phone: e164.nullish(),
  service_id: z.string().uuid().nullish(),
  requested_date: isoDate.nullish(),
  requested_time: hhmm.nullish(),
  notes: z.string().max(500).nullish(),
  confirmation: z.enum(["yes", "no"]).nullish(),
  slot_choice: z.number().int().min(1).max(10).nullish(),
});
export type TurnSignal = z.infer<typeof TurnSignalSchema>;

/** The structured extraction stored with each message (shape from the product spec). */
export const ExtractionSchema = z.object({
  intent: z.enum(INTENTS),
  language: z.enum(LANGS),
  customer_name: z.string(),
  phone: z.string(),
  service: z.string(),
  requested_date: z.string(),
  requested_time: z.string(),
  notes: z.string(),
  missing_fields: z.array(z.enum(["service", "requested_date", "requested_time", "customer_name", "phone"])),
  requires_human_approval: z.literal(true),
});
export type Extraction = z.infer<typeof ExtractionSchema>;

export const SlotSchema = z.object({ starts_at: z.string(), ends_at: z.string() });
export type Slot = z.infer<typeof SlotSchema>;

export const DraftSchema = z.object({
  service_id: z.string().uuid().nullish(),
  requested_date: isoDate.nullish(),
  requested_time: hhmm.nullish(),
  starts_at: z.string().nullish(),
  customer_name: z.string().max(80).nullish(),
  phone: e164.nullish(),
  notes: z.string().max(500).nullish(),
});
export type Draft = z.infer<typeof DraftSchema>;

export const ConversationStateSchema = z.object({
  language: z.enum(LANGS).nullish(),
  intent: z.enum(INTENTS).nullish(),
  stage: z.enum(["idle", "collecting", "offering_slots", "confirming", "submitted"]).default("idle"),
  awaiting: z.enum([
    "service", "requested_date", "requested_time", "customer_name", "phone", "confirmation",
    "new_time", "which_appointment", "lookup_phone", "alternative",
  ]).nullish(),
  draft: DraftSchema.default({}),
  offered_slots: z.array(SlotSchema).max(10).default([]),
  // Reschedule / cancel target
  change: z.object({
    type: z.enum(["RESCHEDULE", "CANCELLATION"]),
    appointment_id: z.string().uuid().nullish(),
    customer_id: z.string().uuid().nullish(),
    service_id: z.string().uuid().nullish(),
  }).nullish(),
  appointment_choices: z.array(z.object({
    appointment_id: z.string().uuid(),
    customer_id: z.string().uuid(),
    service_id: z.string().uuid(),
    starts_at: z.string(),
    status: z.string(),
  })).max(10).default([]),
  last_request_id: z.string().uuid().nullish(),
  // Set by the notification dispatcher when staff propose another time.
  alternative_request_id: z.string().uuid().nullish(),
  misunderstood: z.number().int().min(0).default(0),
});
export type ConversationState = z.infer<typeof ConversationStateSchema>;

export function parseState(raw: unknown): ConversationState {
  const r = ConversationStateSchema.safeParse(raw ?? {});
  return r.success ? r.data : ConversationStateSchema.parse({});
}

export interface CatalogService {
  id: string;
  name_en: string;
  name_ta: string | null;
  price: number;
  promo_price: number | null;
  duration_minutes: number;
  aliases?: string[];
}

export interface SalonContext {
  id: string;
  name: string;
  timezone: string;
  currency: string;
  phone: string | null;
  address: string | null;
  hours: { weekday: number; opens_at: string; closes_at: string }[];
  services: CatalogService[];
  ai_instructions?: string | null;
  /** Person the assistant speaks for (e.g. the owner). Null = default VAANI persona. */
  assistant_owner_name_en?: string | null;
  assistant_owner_name_ta?: string | null;
  /** TTS voice for spoken replies (operator-set; see migration 20261224000009). */
  tts_voice_id?: string | null;
}
