import { describe, expect, it } from "vitest";
import { hmacSha256Hex, parseWebhook, verifyChallenge, verifySignature, withinServiceWindow } from "@shared/whatsapp.ts";
import { formatNotification } from "@shared/notify-format.ts";

const SECRET = "test-app-secret";
const payload = {
  object: "whatsapp_business_account",
  entry: [{ id: "1", changes: [{ field: "messages", value: {
    messaging_product: "whatsapp",
    metadata: { display_phone_number: "15550000000", phone_number_id: "PNID" },
    contacts: [{ profile: { name: "Arun" }, wa_id: "919876543210" }],
    messages: [
      { from: "919876543210", id: "wamid.TEXT", timestamp: "1764750000", type: "text", text: { body: "naalaiku haircut venum" } },
      { from: "919876543210", id: "wamid.VOICE", timestamp: "1764750001", type: "audio", audio: { id: "MEDIA1", mime_type: "audio/ogg; codecs=opus", voice: true } },
    ],
    statuses: [{ id: "wamid.OUT", status: "failed", recipient_id: "919876543210", errors: [{ code: 131047, title: "Re-engagement message" }] }],
  } }] }],
};

describe("webhook verification", () => {
  it("accepts the correct verify token and echoes the challenge", () => {
    const p = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": "tok", "hub.challenge": "123" });
    expect(verifyChallenge(p, "tok")).toBe("123");
    expect(verifyChallenge(p, "other")).toBeNull();
    expect(verifyChallenge(p, "")).toBeNull();
  });

  it("validates X-Hub-Signature-256 over the raw body", async () => {
    const body = JSON.stringify(payload);
    const sig = "sha256=" + (await hmacSha256Hex(SECRET, body));
    expect(await verifySignature(SECRET, body, sig)).toBe(true);
    expect(await verifySignature(SECRET, body + " ", sig)).toBe(false);
    expect(await verifySignature("wrong", body, sig)).toBe(false);
    expect(await verifySignature(SECRET, body, null)).toBe(false);
    expect(await verifySignature("", body, sig)).toBe(false);
  });

  it("matches a known HMAC vector", async () => {
    // RFC 4231-style sanity check with a fixed key/message
    expect(await hmacSha256Hex("key", "The quick brown fox jumps over the lazy dog"))
      .toBe("f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8");
  });
});

describe("payload parsing", () => {
  it("extracts text, voice and status updates", () => {
    const { messages, statuses } = parseWebhook(payload);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toMatchObject({ phoneNumberId: "PNID", waMessageId: "wamid.TEXT", from: "919876543210", profileName: "Arun", text: "naalaiku haircut venum" });
    expect(messages[1]).toMatchObject({ type: "audio", audioMediaId: "MEDIA1", text: null });
    expect(statuses[0]).toMatchObject({ waMessageId: "wamid.OUT", status: "failed", error: "131047: Re-engagement message" });
  });

  it("ignores unrelated payloads", () => {
    expect(parseWebhook({ object: "page" })).toEqual({ messages: [], statuses: [] });
    expect(parseWebhook(null)).toEqual({ messages: [], statuses: [] });
  });
});

describe("messaging window", () => {
  it("allows free text only within 24h of the last customer message", () => {
    const now = new Date("2026-12-03T12:00:00Z");
    expect(withinServiceWindow("2026-12-03T00:00:00Z", now)).toBe(true);
    expect(withinServiceWindow("2026-12-02T11:00:00Z", now)).toBe(false);
    expect(withinServiceWindow(null, now)).toBe(false);
  });
});

describe("notification copy", () => {
  const p = { salon_name: "Glow", timezone: "Asia/Kolkata", service_en: "Haircut", service_ta: "ஹேர் கட்", starts_at: "2026-12-04T11:30:00Z", price: 300, currency: "INR", staff_name: "Kavi" };
  it("approval message in both languages", () => {
    expect(formatNotification("APPROVED", "en", p)).toContain("is confirmed");
    expect(formatNotification("APPROVED", "ta", p)).toContain("உறுதிப்படுத்தப்பட்டது");
    expect(formatNotification("APPROVED", "en", p)).toContain("5:00");
  });
  it("rejection includes the reason", () => {
    expect(formatNotification("REJECTED", "en", { ...p, reason: "Fully booked" })).toContain("Fully booked");
  });
});

describe("webhook signature fails closed", () => {
  it("rejects every request when the app secret is not configured", async () => {
    const body = '{"object":"whatsapp_business_account"}';
    // An attacker can't know the secret; any well-formed signature must still be refused.
    const forged = "sha256=" + (await hmacSha256Hex("guess", body));
    expect(await verifySignature("", body, forged)).toBe(false);
  });
});

describe("WhatsApp template events stay in sync with the database", async () => {
  const { TEMPLATE_EVENTS } = await import("@/lib/whatsapp-templates");
  const { templateParams } = await import("@shared/notify-format.ts");
  const files = import.meta.glob<string>("../../supabase/migrations/*.sql", { query: "?raw", import: "default", eager: true });
  const sql = Object.keys(files).sort().map((k) => files[k]).join("\n");
  const enumBody = /create type public\.notification_event as enum \(([^)]*)\)/.exec(sql)?.[1] ?? "";
  const enumValues = [...enumBody.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
  const emitted = new Set([...sql.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]));
  const sample = { salon_name: "H&S Salon", service_en: "Beard Trim", service_ta: "தாடி டிரிம்", starts_at: "2026-12-05T11:30:00Z",
    proposed_starts_at: "2026-12-05T12:30:00Z", timezone: "Asia/Kolkata", message: "Which stylist?" };

  it.each(TEMPLATE_EVENTS.map((t) => t.event))("%s is a real, emitted event with copy and three template parameters", (event) => {
    expect(enumValues).toContain(event);
    expect(emitted.has(event)).toBe(true);
    for (const lang of ["en", "ta"] as const) {
      expect(formatNotification(event, lang, sample)).not.toBe("");
      const params = templateParams(event, lang, sample);
      expect(params).toHaveLength(3);
      expect(params.every((p) => p.length > 0)).toBe(true);
    }
  });
});
