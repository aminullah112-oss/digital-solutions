import type { SupabaseClient } from "@supabase/supabase-js";
import type { CustomerAppointment, EnginePorts, LlmPort } from "./engine.ts";
import { handleTurn } from "./engine.ts";
import { type Lang, parseState, type SalonContext } from "./schemas.ts";
import { log } from "./http.ts";

/** Database-backed engine ports. `db` must be a service-role client (server only). */

export async function loadSalonContext(db: SupabaseClient, salonId: string): Promise<SalonContext> {
  const [salon, services, hours, settings] = await Promise.all([
    db.from("salons").select("id,name,timezone,currency,phone,address,is_active,deleted_at,tts_voice_id").eq("id", salonId).single(),
    db.from("services").select("id,name_en,name_ta,price,promo_price,promo_valid_until,duration_minutes,aliases")
      .eq("salon_id", salonId).eq("is_active", true).is("deleted_at", null).order("name_en"),
    db.from("salon_working_hours").select("weekday,opens_at,closes_at").eq("salon_id", salonId).order("weekday"),
    db.from("salon_settings").select("ai_instructions,assistant_owner_name_en,assistant_owner_name_ta").eq("salon_id", salonId).single(),
  ]);
  for (const r of [salon, services, hours, settings]) if (r.error) throw r.error;
  if (!salon.data!.is_active || salon.data!.deleted_at) throw new Error("SALON_INACTIVE");
  const today = new Date().toISOString().slice(0, 10);
  return {
    ...salon.data!,
    hours: hours.data!,
    ai_instructions: settings.data!.ai_instructions,
    assistant_owner_name_en: settings.data!.assistant_owner_name_en,
    assistant_owner_name_ta: settings.data!.assistant_owner_name_ta,
    services: services.data!.map((s) => ({
      id: s.id, name_en: s.name_en, name_ta: s.name_ta, duration_minutes: s.duration_minutes, aliases: s.aliases,
      price: Number(s.price),
      promo_price: s.promo_price != null && (!s.promo_valid_until || s.promo_valid_until >= today) ? Number(s.promo_price) : null,
    })),
  };
}

function rpcError(e: { message?: string } | null) {
  return new Error(e?.message ?? "RPC_FAILED");
}

export function dbPorts(db: SupabaseClient, ctx: { salonId: string; conversationId: string; channel: string; llm?: LlmPort | null }): EnginePorts {
  return {
    llm: ctx.llm,
    log: (event, data) => log(event, { ...data, conversation_id: ctx.conversationId }),
    async getSlots(serviceId, date) {
      const { data, error } = await db.rpc("get_available_slots", { p_salon: ctx.salonId, p_service: serviceId, p_date: date });
      if (error) throw rpcError(error);
      return (data ?? []).map((r: any) => ({ starts_at: new Date(r.starts_at).toISOString(), ends_at: new Date(r.ends_at).toISOString() }));
    },
    async submitBooking(i) {
      const { data, error } = await db.rpc("submit_booking_request", {
        p: { ...i, salon_id: ctx.salonId, channel: ctx.channel, conversation_id: ctx.conversationId },
      });
      if (error) throw rpcError(error);
      return data;
    },
    async findAppointments(phone) {
      const { data: cust, error } = await db.from("customers").select("id").eq("salon_id", ctx.salonId).eq("phone_e164", phone).is("deleted_at", null).maybeSingle();
      if (error) throw rpcError(error);
      if (!cust) return [];
      const { data: appts, error: e2 } = await db.from("appointments")
        .select("id,customer_id,service_id,starts_at,status,appointment_requests(status,type)")
        .eq("salon_id", ctx.salonId).eq("customer_id", cust.id)
        .in("status", ["PENDING_APPROVAL", "APPROVED", "RESCHEDULE_REQUESTED"])
        .gt("starts_at", new Date().toISOString()).order("starts_at").limit(5);
      if (e2) throw rpcError(e2);
      return (appts ?? []).map((a: any): CustomerAppointment => {
        const open = (a.appointment_requests ?? []).find((r: any) => ["NEEDS_INFO", "ALTERNATIVE_SUGGESTED"].includes(r.status));
        return { appointment_id: a.id, customer_id: a.customer_id, service_id: a.service_id, starts_at: new Date(a.starts_at).toISOString(), status: open?.status ?? a.status };
      });
    },
    async submitChange(i) {
      const { data, error } = await db.rpc("submit_change_request", {
        p: { ...i, salon_id: ctx.salonId, channel: ctx.channel, conversation_id: ctx.conversationId },
      });
      if (error) throw rpcError(error);
      return data;
    },
    async requestHandoff(reason) {
      const { error } = await db.rpc("request_handoff", { p_conversation: ctx.conversationId, p_reason: reason });
      if (error) throw rpcError(error);
    },
    async acceptAlternative(requestId) {
      const { error } = await db.rpc("accept_alternative", { p_request: requestId, p_conversation: ctx.conversationId });
      if (error) throw rpcError(error);
    },
  };
}

export interface ProcessResult { reply: string | null; language: Lang; mode: "AI" | "HUMAN"; actions: string[] }

/**
 * Stores an inbound customer message, runs the engine (unless a human has taken over),
 * stores the reply and the new state with optimistic concurrency.
 */
export async function processCustomerMessage(db: SupabaseClient, args: {
  salon: SalonContext; conversationId: string; text: string; modality: "TEXT" | "VOICE"; mediaPath?: string | null;
  knownPhone?: string | null; preferredLanguage?: Lang | null; llm?: LlmPort | null; channel: string;
}): Promise<ProcessResult> {
  const { salon, conversationId } = args;
  const { data: conv, error } = await db.from("conversations").select("*").eq("id", conversationId).single();
  if (error) throw error;

  const now = new Date();
  const ins = await db.from("conversation_messages").insert({
    salon_id: salon.id, conversation_id: conversationId, direction: "IN", sender: "CUSTOMER",
    content: args.text.slice(0, 8000), modality: args.modality, media_path: args.mediaPath ?? null,
  });
  if (ins.error) throw ins.error;
  await db.from("conversations").update({
    last_message_at: now.toISOString(), last_inbound_at: now.toISOString(), inbound_count: conv.inbound_count + 1,
  }).eq("id", conversationId);

  if (conv.mode === "HUMAN") {
    return { reply: null, language: (conv.language ?? args.preferredLanguage ?? "en") as Lang, mode: "HUMAN", actions: [] };
  }

  const { data: hist } = await db.from("conversation_messages").select("sender,content")
    .eq("conversation_id", conversationId).order("created_at", { ascending: false }).limit(13);
  const history = (hist ?? []).slice(1).reverse()
    .filter((m: any) => m.sender === "CUSTOMER" || m.sender === "AI")
    .map((m: any) => ({ role: m.sender === "CUSTOMER" ? "customer" as const : "assistant" as const, content: m.content }));

  let state = parseState(conv.state);
  let version: number = conv.state_version;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ports = dbPorts(db, { salonId: salon.id, conversationId, channel: args.channel, llm: args.llm });
    const result = await handleTurn({
      text: args.text, salon, state, now, conversationId, preferredLanguage: args.preferredLanguage ?? (conv.language as Lang | null),
      knownPhone: args.knownPhone, history,
    }, ports);
    const upd = await db.from("conversations").update({
      state: result.state, state_version: version + 1, language: result.language,
    }).eq("id", conversationId).eq("state_version", version).select("id");
    if (upd.error) throw upd.error;
    if (upd.data && upd.data.length === 1) {
      const out = await db.from("conversation_messages").insert({
        salon_id: salon.id, conversation_id: conversationId, direction: "OUT", sender: "AI",
        content: result.reply, language: result.language, intent: result.intent, extraction: result.extraction,
      });
      if (out.error) throw out.error;
      // The inbound message gets the extraction too (for analytics and staff review).
      await db.from("conversations").update({ last_message_at: new Date().toISOString() }).eq("id", conversationId);
      const mode = result.actions.includes("handoff") ? "HUMAN" : "AI";
      return { reply: result.reply, language: result.language, mode, actions: result.actions };
    }
    // Someone else updated the state concurrently: reload and re-run on fresh state.
    // Submissions are idempotent (idempotency_key), so a re-run cannot create duplicates.
    const fresh = await db.from("conversations").select("state,state_version,mode").eq("id", conversationId).single();
    if (fresh.error) throw fresh.error;
    if (fresh.data.mode === "HUMAN") return { reply: null, language: state.language ?? "en", mode: "HUMAN", actions: [] };
    state = parseState(fresh.data.state);
    version = fresh.data.state_version;
  }
  throw new Error("CONVERSATION_BUSY");
}
