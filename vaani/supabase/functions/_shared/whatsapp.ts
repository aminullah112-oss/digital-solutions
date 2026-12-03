/** Meta WhatsApp Cloud API helpers (runtime-agnostic: WebCrypto + fetch). */

export async function hmacSha256Hex(secret: string, body: Uint8Array | string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const data = typeof body === "string" ? enc.encode(body) : body;
  const sig = await crypto.subtle.sign("HMAC", key, data as BufferSource);
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Validates X-Hub-Signature-256 against the raw request body. */
export async function verifySignature(appSecret: string, rawBody: Uint8Array | string, header: string | null): Promise<boolean> {
  if (!appSecret || !header?.startsWith("sha256=")) return false;
  const expected = await hmacSha256Hex(appSecret, rawBody);
  return timingSafeEqual(expected, header.slice(7).toLowerCase());
}

/** GET verification handshake. Returns the challenge to echo, or null. */
export function verifyChallenge(params: URLSearchParams, verifyToken: string): string | null {
  if (!verifyToken) return null;
  if (params.get("hub.mode") === "subscribe" && params.get("hub.verify_token") === verifyToken) {
    return params.get("hub.challenge");
  }
  return null;
}

export interface InboundMessage {
  phoneNumberId: string;
  waMessageId: string;
  from: string; // wa_id, digits only
  profileName: string | null;
  timestamp: Date;
  type: string;
  text: string | null;
  audioMediaId: string | null;
  audioMime: string | null;
  raw: unknown;
}
export interface StatusUpdate { phoneNumberId: string; waMessageId: string; status: string; error: string | null }

/** Flattens a webhook payload into messages and delivery statuses. Unknown shapes are ignored. */
export function parseWebhook(payload: any): { messages: InboundMessage[]; statuses: StatusUpdate[] } {
  const messages: InboundMessage[] = [];
  const statuses: StatusUpdate[] = [];
  if (payload?.object !== "whatsapp_business_account") return { messages, statuses };
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages") continue;
      const v = change.value ?? {};
      const phoneNumberId = String(v.metadata?.phone_number_id ?? "");
      const names = new Map<string, string>((v.contacts ?? []).map((c: any) => [String(c.wa_id), c.profile?.name ?? null]));
      for (const m of v.messages ?? []) {
        const audio = m.type === "audio" ? m.audio : m.type === "voice" ? m.voice : null;
        messages.push({
          phoneNumberId,
          waMessageId: String(m.id),
          from: String(m.from),
          profileName: names.get(String(m.from)) ?? null,
          timestamp: new Date(Number(m.timestamp) * 1000),
          type: String(m.type),
          text: m.type === "text" ? String(m.text?.body ?? "") : m.type === "button" ? String(m.button?.text ?? "")
            : m.type === "interactive" ? String(m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "") : null,
          audioMediaId: audio?.id ?? null,
          audioMime: audio?.mime_type ?? null,
          raw: m,
        });
      }
      for (const s of v.statuses ?? []) {
        statuses.push({
          phoneNumberId,
          waMessageId: String(s.id),
          status: String(s.status),
          error: s.errors?.[0] ? `${s.errors[0].code}: ${s.errors[0].title ?? s.errors[0].message ?? ""}` : null,
        });
      }
    }
  }
  return { messages, statuses };
}

export interface WhatsAppConfig { accessToken: string; phoneNumberId: string; apiVersion?: string }
const base = (c: WhatsAppConfig) => `https://graph.facebook.com/${c.apiVersion ?? "v23.0"}`;

export class WhatsAppError extends Error {
  constructor(message: string, public code: number | null, public retryable: boolean) { super(message); }
}

async function post(c: WhatsAppConfig, body: unknown): Promise<string> {
  const res = await fetch(`${base(c)}/${c.phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${c.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ messaging_product: "whatsapp", ...(body as object) }),
  });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = json?.error?.code ?? null;
    // 131047: outside the 24h customer-service window -> needs a template. 4/80007/130429: rate limits.
    const retryable = res.status >= 500 || [4, 80007, 130429, 131000].includes(code);
    throw new WhatsAppError(`whatsapp ${res.status} ${code}: ${json?.error?.message ?? "unknown"}`, code, retryable);
  }
  return String(json.messages?.[0]?.id ?? "");
}

export function sendText(c: WhatsAppConfig, to: string, text: string) {
  return post(c, { to, type: "text", text: { body: text.slice(0, 4096), preview_url: false } });
}

export function sendTemplate(c: WhatsAppConfig, to: string, name: string, languageCode: string, params: string[]) {
  return post(c, {
    to, type: "template",
    template: {
      name, language: { code: languageCode },
      components: params.length ? [{ type: "body", parameters: params.map((p) => ({ type: "text", text: p })) }] : [],
    },
  });
}

export function markRead(c: WhatsAppConfig, messageId: string) {
  return post(c, { status: "read", message_id: messageId });
}

/** Downloads inbound media (two-step: metadata URL, then authenticated binary fetch). */
export async function downloadMedia(c: WhatsAppConfig, mediaId: string, maxBytes = 16 * 1024 * 1024): Promise<Blob> {
  const meta = await fetch(`${base(c)}/${mediaId}`, { headers: { Authorization: `Bearer ${c.accessToken}` } });
  if (!meta.ok) throw new WhatsAppError(`media meta ${meta.status}`, null, meta.status >= 500);
  const m: any = await meta.json();
  if (Number(m.file_size ?? 0) > maxBytes) throw new WhatsAppError("media too large", null, false);
  const url = new URL(String(m.url));
  if (!/(^|\.)(fbsbx\.com|facebook\.com|whatsapp\.net)$/.test(url.hostname)) throw new WhatsAppError("unexpected media host", null, false);
  const bin = await fetch(url, { headers: { Authorization: `Bearer ${c.accessToken}` } });
  if (!bin.ok) throw new WhatsAppError(`media download ${bin.status}`, null, bin.status >= 500);
  const buf = await bin.arrayBuffer();
  if (buf.byteLength > maxBytes) throw new WhatsAppError("media too large", null, false);
  return new Blob([buf], { type: String(m.mime_type ?? "audio/ogg") });
}

/** True when free-form messages are allowed (customer wrote within the last 24h). */
export function withinServiceWindow(lastInboundAt: string | Date | null | undefined, now = new Date()): boolean {
  if (!lastInboundAt) return false;
  return now.getTime() - new Date(lastInboundAt).getTime() < 24 * 3600 * 1000 - 5 * 60 * 1000;
}
