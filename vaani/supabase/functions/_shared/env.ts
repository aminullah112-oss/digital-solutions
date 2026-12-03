import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { openAiLlm } from "./openai.ts";
import type { LlmPort } from "./engine.ts";

declare const Deno: { env: { get(k: string): string | undefined } };
export const env = (k: string) => Deno.env.get(k);

export function serviceClient(): SupabaseClient {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Returns null when OPENAI_API_KEY is not configured: the engine then uses the rule extractor. */
export function llmFromEnv(): LlmPort | null {
  const key = env("OPENAI_API_KEY");
  if (!key || env("AI_EXTRACTOR") === "rules") return null;
  return openAiLlm({ apiKey: key, model: env("OPENAI_MODEL") ?? "gpt-4.1-mini" });
}

/**
 * Browser origins allowed to call the public functions. Fails closed: with neither
 * ALLOWED_ORIGINS nor PUBLIC_APP_URL set, no cross-origin browser call is allowed.
 * "*" is honoured only when set explicitly (local development).
 */
export function allowedOrigins(): string[] {
  const raw = env("ALLOWED_ORIGINS") ?? env("PUBLIC_APP_URL") ?? "";
  const list = raw.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
  if (!list.length) console.warn(JSON.stringify({ level: "warn", msg: "ALLOWED_ORIGINS is not set; browser requests will be refused" }));
  return list;
}
