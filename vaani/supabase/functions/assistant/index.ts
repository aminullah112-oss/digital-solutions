// Website assistant (text + voice). Public endpoint: callers are anonymous visitors.
// Auth model: `start` issues a random session token; only its SHA-256 is stored. Every later
// call must present the token, and can only touch that one conversation.
import { allowedOrigins, env, llmFromEnv, serviceClient } from "../_shared/env.ts";
import { corsHeaders, HttpError, json, log, randomToken, sha256Hex } from "../_shared/http.ts";
import { loadSalonContext, processCustomerMessage } from "../_shared/db.ts";
import { speechFromEnv } from "../_shared/speech.ts";
import { R } from "../_shared/replies.ts";
import type { Lang } from "../_shared/schemas.ts";
import { detectLanguage } from "../_shared/text.ts";

const MAX_TEXT = 1000;
const MAX_AUDIO_BYTES = 5 * 1024 * 1024; // ~60s of opus/webm
const MAX_MESSAGES_PER_CONVERSATION = 80;
const VOICE_NOTICE_VERSION = "voice-2026-12";
// Caps model spend if a booking link is abused: new website conversations per salon per window.
const MAX_NEW_CONVERSATIONS = Number(env("WEB_CONVERSATION_LIMIT") ?? 120);
const NEW_CONVERSATION_WINDOW_MIN = 10;
/** A reloaded page may pick its chat back up within this window of the last message. */
const RESUME_WINDOW_HOURS = 24;
const RESUME_MAX_MESSAGES = 200;

const db = serviceClient();
const speech = speechFromEnv(env);
const llm = llmFromEnv();

async function conversationFor(token: string | null, opts: { readOnly?: boolean } = {}) {
  if (!token || token.length < 20) throw new HttpError(401, "INVALID_SESSION");
  const { data, error } = await db.from("conversations").select("id,salon_id,language,mode,inbound_count,closed_at,channel,last_message_at")
    .eq("session_token_hash", await sha256Hex(token)).maybeSingle();
  if (error) throw error;
  if (!data || data.closed_at) throw new HttpError(401, "INVALID_SESSION");
  // Reading back a conversation at its message limit is fine; only new messages are refused.
  if (!opts.readOnly && data.inbound_count >= MAX_MESSAGES_PER_CONVERSATION) throw new HttpError(429, "CONVERSATION_LIMIT");
  return data;
}

async function start(body: any) {
  const slug = String(body.salon_slug ?? "");
  const lang: Lang = body.language === "ta" ? "ta" : "en";
  const { data: salonRow, error } = await db.from("salons").select("id,name,is_active,deleted_at").eq("slug", slug).maybeSingle();
  if (error) throw error;
  if (!salonRow || !salonRow.is_active || salonRow.deleted_at) throw new HttpError(404, "SALON_NOT_FOUND");
  const since = new Date(Date.now() - NEW_CONVERSATION_WINDOW_MIN * 60_000).toISOString();
  const { count, error: ce } = await db.from("conversations").select("id", { count: "exact", head: true })
    .eq("salon_id", salonRow.id).eq("channel", "WEB_CHAT").gte("created_at", since);
  if (ce) throw ce;
  if ((count ?? 0) >= MAX_NEW_CONVERSATIONS) {
    log("assistant.start_rate_limited", { salon_id: salonRow.id, count });
    throw new HttpError(429, "BUSY");
  }
  const { data: persona, error: pe } = await db.from("salon_settings")
    .select("assistant_owner_name_en,assistant_owner_name_ta").eq("salon_id", salonRow.id).single();
  if (pe) throw pe;
  const token = randomToken();
  const welcome = R.welcome({ name: salonRow.name, ...persona }, lang);
  const { data: conv, error: e2 } = await db.from("conversations").insert({
    salon_id: salonRow.id, channel: "WEB_CHAT", language: lang, session_token_hash: await sha256Hex(token),
  }).select("id").single();
  if (e2) throw e2;
  await db.from("conversation_messages").insert({
    salon_id: salonRow.id, conversation_id: conv.id, direction: "OUT", sender: "AI", content: welcome, language: lang,
  });
  await db.from("consent_records").insert({
    salon_id: salonRow.id, conversation_id: conv.id, consent_type: "DATA_PROCESSING", granted: true, channel: "WEB_CHAT",
    notice_version: String(body.notice_version ?? "chat-2026-12"),
  });
  return { token, conversation_id: conv.id, welcome, language: lang, voice_available: Boolean(speech.stt) };
}

async function message(token: string | null, body: any) {
  const conv = await conversationFor(token);
  const text = String(body.text ?? "").trim();
  if (!text) throw new HttpError(400, "EMPTY_MESSAGE");
  if (text.length > MAX_TEXT) throw new HttpError(413, "MESSAGE_TOO_LONG");
  const salon = await loadSalonContext(db, conv.salon_id);
  const lang = (body.language === "ta" || body.language === "en") ? body.language as Lang : null;
  const r = await processCustomerMessage(db, {
    salon, conversationId: conv.id, text, modality: "TEXT", channel: "WEB_CHAT", preferredLanguage: lang, llm,
  });
  return { reply: r.reply ?? R.aiPaused(r.language), language: r.language, mode: r.mode, actions: r.actions };
}

async function voice(token: string | null, form: FormData) {
  const conv = await conversationFor(token);
  if (!speech.stt) throw new HttpError(503, "VOICE_UNAVAILABLE");
  if (form.get("consent") !== "true") throw new HttpError(400, "VOICE_CONSENT_REQUIRED");
  const audio = form.get("audio");
  if (!(audio instanceof Blob) || audio.size === 0) throw new HttpError(400, "NO_AUDIO");
  if (audio.size > MAX_AUDIO_BYTES) throw new HttpError(413, "AUDIO_TOO_LONG");
  const hint = form.get("language") === "ta" ? "ta" : form.get("language") === "en" ? "en" : null;

  // Record voice consent once per conversation (idempotent enough: a row per accepted recording session).
  const { count } = await db.from("consent_records").select("id", { count: "exact", head: true })
    .eq("conversation_id", conv.id).eq("consent_type", "VOICE_PROCESSING");
  if (!count) {
    await db.from("consent_records").insert({
      salon_id: conv.salon_id, conversation_id: conv.id, consent_type: "VOICE_PROCESSING", granted: true,
      channel: "WEB_VOICE", notice_version: VOICE_NOTICE_VERSION,
    });
  }

  const tr = await speech.stt.transcribe(audio, { language: hint });
  if (!tr.text) return { transcript: "", reply: null, error: "NOT_UNDERSTOOD" };
  const salon = await loadSalonContext(db, conv.salon_id);
  // Website voice audio is transcribed and discarded (not stored) to minimise retained personal data.
  const r = await processCustomerMessage(db, {
    salon, conversationId: conv.id, text: tr.text, modality: "VOICE", channel: "WEB_VOICE",
    preferredLanguage: detectLanguage(tr.text) ?? hint, llm,
  });
  const reply = r.reply ?? R.aiPaused(r.language);
  let audioB64: string | null = null;
  let mime: string | null = null;
  if (speech.tts && form.get("speak") !== "false") {
    try {
      const out = await speech.tts.synthesize(reply, r.language, { voiceId: salon.tts_voice_id });
      audioB64 = btoa(Array.from(out.audio, (b) => String.fromCharCode(b)).join(""));
      mime = out.mime;
    } catch (e) {
      log("tts.failed", { error: String(e) }); // text reply still works
    }
  }
  return { transcript: tr.text, reply, language: r.language, mode: r.mode, actions: r.actions, audio: audioB64, audio_mime: mime };
}

/**
 * Restores a web chat after a page reload. The token is the bearer for this one conversation only
 * (the browser keeps it in localStorage); it returns nothing the customer has not already been shown.
 */
async function resume(token: string | null) {
  const conv = await conversationFor(token, { readOnly: true });
  if (conv.channel !== "WEB_CHAT" && conv.channel !== "WEB_VOICE") throw new HttpError(401, "INVALID_SESSION");
  if (Date.now() - Date.parse(conv.last_message_at) > RESUME_WINDOW_HOURS * 3_600_000) throw new HttpError(410, "SESSION_EXPIRED");
  const { data, error } = await db.from("conversation_messages").select("id,sender,content,modality,created_at")
    .eq("conversation_id", conv.id).order("created_at", { ascending: false }).limit(RESUME_MAX_MESSAGES);
  if (error) throw error;
  const messages = (data ?? []).reverse();
  const { data: req } = await db.from("appointment_requests").select("status")
    .eq("conversation_id", conv.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const cursor = messages.length ? messages[messages.length - 1].created_at : new Date(0).toISOString();
  return {
    conversation_id: conv.id, language: conv.language ?? "en", mode: conv.mode, request_status: req?.status ?? null,
    voice_available: Boolean(speech.stt), cursor,
    messages: messages.map((m) => ({ id: m.id, sender: m.sender, content: m.content, voice: m.modality === "VOICE", created_at: m.created_at })),
  };
}

async function poll(token: string | null, body: any) {
  const conv = await conversationFor(token);
  const since = typeof body.since === "string" && !Number.isNaN(Date.parse(body.since)) ? body.since : new Date(0).toISOString();
  // The cursor only ever advances to a stored message's created_at (server clock), never the customer's
  // phone clock, so a skewed device clock cannot hide messages.
  const { data, error } = await db.from("conversation_messages").select("id,sender,content,created_at")
    .eq("conversation_id", conv.id).gt("created_at", since).in("sender", ["STAFF", "SYSTEM"])
    .order("created_at").limit(50);
  if (error) throw error;
  const { data: req } = await db.from("appointment_requests").select("status")
    .eq("conversation_id", conv.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
  const cursor = data?.length ? data[data.length - 1].created_at : since;
  return { messages: data, mode: conv.mode, request_status: req?.status ?? null, cursor };
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get("origin"), allowedOrigins());
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405, cors);
  const action = new URL(req.url).searchParams.get("action") ?? "message";
  const token = req.headers.get("x-vaani-session");
  try {
    if (action === "voice") return json(await voice(token, await req.formData()), 200, cors);
    const body = await req.json().catch(() => ({}));
    if (action === "start") return json(await start(body), 200, cors);
    if (action === "message") return json(await message(token, body), 200, cors);
    if (action === "poll") return json(await poll(token, body), 200, cors);
    if (action === "resume") return json(await resume(token), 200, cors);
    return json({ error: "UNKNOWN_ACTION" }, 400, cors);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.code }, e.status, cors);
    log("assistant.error", { action, error: String((e as Error)?.message ?? e) });
    return json({ error: "INTERNAL" }, 500, cors);
  }
});
