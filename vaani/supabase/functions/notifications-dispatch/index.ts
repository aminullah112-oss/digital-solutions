// Outbox dispatcher. Sends committed notifications (WhatsApp / website chat) and runs housekeeping.
// Invoked by pg_cron every minute (Authorization: Bearer <DISPATCH_SECRET>) and by the dashboard
// right after a staff decision (staff JWT) so customers hear back immediately.
import { env, serviceClient } from "../_shared/env.ts";
import { corsHeaders, json, log, timingSafeEqual } from "../_shared/http.ts";
import { allowedOrigins } from "../_shared/env.ts";
import { formatNotification, templateParams } from "../_shared/notify-format.ts";
import { sendTemplate, sendText, WhatsAppError, withinServiceWindow } from "../_shared/whatsapp.ts";
import { createClient } from "@supabase/supabase-js";
import type { Lang } from "../_shared/schemas.ts";

const db = serviceClient();

async function authorized(req: Request): Promise<boolean> {
  const auth = req.headers.get("authorization") ?? "";
  const secret = env("DISPATCH_SECRET");
  if (secret && timingSafeEqual(auth, `Bearer ${secret}`)) return true;
  // A signed-in salon member may trigger a dispatch run (it only sends what is already queued).
  const jwt = auth.replace(/^Bearer\s+/i, "");
  if (!jwt) return false;
  const userClient = createClient(env("SUPABASE_URL")!, env("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false },
  });
  const { data } = await userClient.rpc("my_salons");
  return Array.isArray(data) && data.length > 0;
}

async function deliver(n: any): Promise<{ ok: true; providerId?: string } | { ok: false; error: string; retryable: boolean }> {
  const lang = (n.language ?? "en") as Lang;
  const text = formatNotification(n.event, lang, n.payload ?? {});
  if (!text) return { ok: false, error: "No copy for event " + n.event, retryable: false };

  if (n.channel === "WEB") {
    if (!n.conversation_id) return { ok: false, error: "No conversation", retryable: false };
    const ins = await db.from("conversation_messages").insert({
      salon_id: n.salon_id, conversation_id: n.conversation_id, direction: "OUT", sender: "SYSTEM", content: text, language: lang,
    }).select("id").single();
    if (ins.error) return { ok: false, error: ins.error.message, retryable: true };
    await afterSend(n);
    return { ok: true, providerId: ins.data.id };
  }

  if (n.channel === "WHATSAPP") {
    const { data: salon } = await db.from("salons").select("whatsapp_phone_number_id").eq("id", n.salon_id).single();
    const token = env("WHATSAPP_ACCESS_TOKEN");
    if (!salon?.whatsapp_phone_number_id || !token) return { ok: false, error: "WhatsApp not configured for salon", retryable: false };
    const cfg = { accessToken: token, phoneNumberId: salon.whatsapp_phone_number_id, apiVersion: env("WHATSAPP_API_VERSION") ?? "v23.0" };
    const { data: conv } = n.conversation_id
      ? await db.from("conversations").select("last_inbound_at").eq("id", n.conversation_id).maybeSingle()
      : { data: null };
    try {
      let id: string;
      if (withinServiceWindow(conv?.last_inbound_at)) {
        id = await sendText(cfg, n.recipient, text);
      } else {
        // Outside the 24h window Meta only allows pre-approved templates.
        const { data: settings } = await db.from("salon_settings").select("whatsapp_templates").eq("salon_id", n.salon_id).single();
        const tpl = (settings?.whatsapp_templates ?? {})[n.event];
        if (!tpl) return { ok: false, error: `Outside 24h window and no template configured for ${n.event}`, retryable: false };
        id = await sendTemplate(cfg, n.recipient, tpl, lang === "ta" ? "ta" : "en", templateParams(n.event, lang, n.payload ?? {}));
      }
      await db.from("whatsapp_messages").insert({
        salon_id: n.salon_id, conversation_id: n.conversation_id, wa_message_id: id, direction: "OUT",
        to_wa_id: n.recipient, message_type: "text", body: text, status: "sent",
      });
      if (n.conversation_id) {
        await db.from("conversation_messages").insert({
          salon_id: n.salon_id, conversation_id: n.conversation_id, direction: "OUT", sender: "SYSTEM", content: text, language: lang,
        });
      }
      await afterSend(n);
      return { ok: true, providerId: id };
    } catch (e) {
      if (e instanceof WhatsAppError) return { ok: false, error: e.message, retryable: e.retryable };
      return { ok: false, error: String(e), retryable: true };
    }
  }
  return { ok: false, error: `Channel ${n.channel} not implemented`, retryable: false };
}

/** Lets the engine understand the customer's reply to a proposed alternative time. */
async function afterSend(n: any) {
  if (n.event !== "ALTERNATIVE_SUGGESTED" || !n.conversation_id || !n.request_id) return;
  const { data: c } = await db.from("conversations").select("state,state_version").eq("id", n.conversation_id).single();
  if (!c) return;
  const state = { ...(c.state ?? {}), awaiting: "alternative", alternative_request_id: n.request_id, stage: "confirming" };
  await db.from("conversations").update({ state, state_version: c.state_version + 1 }).eq("id", n.conversation_id).eq("state_version", c.state_version);
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get("origin"), allowedOrigins());
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (!(await authorized(req))) return json({ error: "UNAUTHORIZED" }, 401, cors);

  const hk = await db.rpc("run_housekeeping");
  if (hk.error) log("dispatch.housekeeping_failed", { error: hk.error.message });

  const { data: batch, error } = await db.rpc("claim_notifications", { p_limit: 25 });
  if (error) return json({ error: error.message }, 500, cors);
  let sent = 0, failed = 0;
  for (const n of batch ?? []) {
    const r = await deliver(n);
    const done = await db.rpc("complete_notification", {
      p_id: n.id, p_success: r.ok, p_provider_id: r.ok ? r.providerId ?? null : null,
      p_error: r.ok ? null : r.error, p_retryable: r.ok ? true : r.retryable,
    });
    if (done.error) log("dispatch.complete_failed", { id: n.id, error: done.error.message });
    if (r.ok) sent++; else { failed++; log("dispatch.failed", { id: n.id, event: n.event, error: r.error }); }
  }
  return json({ sent, failed, housekeeping: hk.data ?? null }, 200, cors);
});
