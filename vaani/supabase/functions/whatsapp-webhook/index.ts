// Meta WhatsApp Cloud API webhook. JWT verification is disabled for this function
// (Meta can't send a Supabase JWT); requests are authenticated by X-Hub-Signature-256.
import { env, llmFromEnv, serviceClient } from "../_shared/env.ts";
import { json, log } from "../_shared/http.ts";
import { downloadMedia, type InboundMessage, markRead, parseWebhook, sendText, verifyChallenge, verifySignature, type WhatsAppConfig } from "../_shared/whatsapp.ts";
import { loadSalonContext, processCustomerMessage } from "../_shared/db.ts";
import { speechFromEnv } from "../_shared/speech.ts";
import { R } from "../_shared/replies.ts";
import { detectLanguage } from "../_shared/text.ts";

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

const db = serviceClient();
const llm = llmFromEnv();
const speech = speechFromEnv(env);
const APP_SECRET = env("WHATSAPP_APP_SECRET") ?? "";
const VERIFY_TOKEN = env("WHATSAPP_VERIFY_TOKEN") ?? "";

function waConfig(phoneNumberId: string): WhatsAppConfig {
  return { accessToken: env("WHATSAPP_ACCESS_TOKEN") ?? "", phoneNumberId, apiVersion: env("WHATSAPP_API_VERSION") ?? "v23.0" };
}

async function recordOutbound(salonId: string, conversationId: string, to: string, body: string, waId: string) {
  await db.from("whatsapp_messages").insert({
    salon_id: salonId, conversation_id: conversationId, wa_message_id: waId, direction: "OUT",
    to_wa_id: to, message_type: "text", body, status: "sent",
  });
}

async function handleMessage(m: InboundMessage) {
  const { data: salon } = await db.from("salons").select("id").eq("whatsapp_phone_number_id", m.phoneNumberId).eq("is_active", true).maybeSingle();
  if (!salon) { log("wa.unknown_number", { phone_number_id: m.phoneNumberId }); return; }

  // Deduplication: Meta retries deliveries. The unique wa_message_id makes processing exactly-once.
  const { data: claimed, error } = await db.from("whatsapp_messages").upsert({
    salon_id: salon.id, wa_message_id: m.waMessageId, direction: "IN", from_wa_id: m.from, message_type: m.type,
    body: m.text, media_id: m.audioMediaId, status: "processing", raw: m.raw as Record<string, unknown>,
  }, { onConflict: "wa_message_id", ignoreDuplicates: true }).select("id");
  if (error) throw error;
  if (!claimed?.length) { log("wa.duplicate", { wa_message_id: m.waMessageId }); return; }
  const rowId = claimed[0].id;
  const wa = waConfig(m.phoneNumberId);

  try {
    // One open conversation per customer per salon.
    let { data: conv } = await db.from("conversations").select("id,language")
      .eq("salon_id", salon.id).eq("wa_id", m.from).is("closed_at", null).maybeSingle();
    if (!conv) {
      const ins = await db.from("conversations").insert({ salon_id: salon.id, channel: "WHATSAPP", wa_id: m.from })
        .select("id,language").single();
      if (ins.error) {
        // Lost a race with a concurrent first message: read the winner.
        const again = await db.from("conversations").select("id,language").eq("salon_id", salon.id).eq("wa_id", m.from).is("closed_at", null).single();
        if (again.error) throw again.error;
        conv = again.data;
      } else conv = ins.data;
      await db.from("consent_records").insert({
        salon_id: salon.id, conversation_id: conv!.id, consent_type: "WHATSAPP_MESSAGING", granted: true,
        channel: "WHATSAPP", notice_version: "wa-inbound-2026-12",
      });
    }
    await db.from("whatsapp_messages").update({ conversation_id: conv!.id }).eq("id", rowId);

    let text = m.text ?? "";
    let modality: "TEXT" | "VOICE" = "TEXT";
    let mediaPath: string | null = null;
    if (m.audioMediaId) {
      modality = "VOICE";
      if (!speech.stt) {
        const lang = (conv!.language as "ta" | "en" | null) ?? "ta";
        const msg = lang === "ta" ? "மன்னிக்கவும், குரல் செய்திகளை இப்போது கேட்க முடியவில்லை. தயவுசெய்து எழுத்தில் அனுப்புங்கள்." : "Sorry, I can't listen to voice notes right now. Please type your message.";
        const id = await sendText(wa, m.from, msg);
        await recordOutbound(salon.id, conv!.id, m.from, msg, id);
        await db.from("whatsapp_messages").update({ status: "processed", error: "STT_UNAVAILABLE" }).eq("id", rowId);
        return;
      }
      const audio = await downloadMedia(wa, m.audioMediaId);
      mediaPath = `${salon.id}/${conv!.id}/${crypto.randomUUID()}.ogg`;
      const up = await db.storage.from("voice-notes").upload(mediaPath, audio, { contentType: audio.type, upsert: false });
      if (up.error) { log("wa.voice_store_failed", { error: up.error.message }); mediaPath = null; }
      const tr = await speech.stt.transcribe(audio, { language: (conv!.language as "ta" | "en" | null) ?? null });
      text = tr.text;
    }
    if (!text.trim()) {
      await db.from("whatsapp_messages").update({ status: "ignored" }).eq("id", rowId);
      return;
    }

    const ctx = await loadSalonContext(db, salon.id);
    const r = await processCustomerMessage(db, {
      salon: ctx, conversationId: conv!.id, text, modality, mediaPath, channel: "WHATSAPP",
      knownPhone: `+${m.from}`, preferredLanguage: detectLanguage(text), llm,
    });
    markRead(wa, m.waMessageId).catch(() => {});
    if (r.reply) {
      const id = await sendText(wa, m.from, r.reply);
      await recordOutbound(salon.id, conv!.id, m.from, r.reply, id);
    }
    await db.from("whatsapp_messages").update({ status: "processed" }).eq("id", rowId);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    log("wa.process_failed", { wa_message_id: m.waMessageId, error: msg });
    await db.from("whatsapp_messages").update({ status: "failed", error: msg.slice(0, 500) }).eq("id", rowId);
    // Tell the customer something went wrong rather than going silent.
    try {
      const lang = detectLanguage(m.text ?? "") ?? "ta";
      await sendText(wa, m.from, lang === "ta" ? "மன்னிக்கவும், ஒரு பிழை ஏற்பட்டது. எங்கள் குழு விரைவில் பதில் அளிக்கும்." : "Sorry, something went wrong. Our team will get back to you shortly.");
    } catch { /* already logged */ }
  }
}

async function handleStatuses(statuses: ReturnType<typeof parseWebhook>["statuses"]) {
  for (const s of statuses) {
    await db.from("whatsapp_messages").update({ status: ["sent", "delivered", "read", "failed"].includes(s.status) ? s.status : "sent", error: s.error })
      .eq("wa_message_id", s.waMessageId);
    if (s.status === "failed") {
      // Delivery failed after the API accepted it: surface on the notification for staff.
      await db.from("notifications").update({ status: "FAILED", last_error: `Delivery failed: ${s.error}` })
        .eq("provider_message_id", s.waMessageId);
    }
  }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const challenge = verifyChallenge(url.searchParams, VERIFY_TOKEN);
    return challenge ? new Response(challenge, { status: 200 }) : new Response("forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  const raw = new Uint8Array(await req.arrayBuffer());
  if (!(await verifySignature(APP_SECRET, raw, req.headers.get("x-hub-signature-256")))) {
    log("wa.bad_signature");
    return new Response("invalid signature", { status: 401 });
  }
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); } catch { return new Response("bad json", { status: 400 }); }
  const { messages, statuses } = parseWebhook(payload);

  // Acknowledge fast; Meta retries slow webhooks. Dedup makes retries harmless either way.
  const work = (async () => {
    await handleStatuses(statuses);
    for (const m of messages) await handleMessage(m);
  })().catch((e) => log("wa.batch_failed", { error: String(e) }));
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work); else await work;
  return json({ ok: true });
});
