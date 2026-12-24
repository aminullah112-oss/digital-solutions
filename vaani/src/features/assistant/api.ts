import type { AssistantPersona } from "./copy";
import { functionsUrl, supabase } from "@/lib/supabase";
import type { Lang } from "@/types/db";

export interface PublicSalon {
  id: string; name: string; slug: string; timezone: string; currency: string; phone: string | null; address: string | null;
  default_language: Lang;
  assistant?: AssistantPersona | null;
  services: { id: string; name_en: string; name_ta: string | null; price: number; promo_price: number | null; duration_minutes: number }[];
}

export class AssistantError extends Error { constructor(public code: string, public status: number) { super(code); } }

const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

async function call<T>(action: string, init: { token?: string; json?: unknown; form?: FormData }): Promise<T> {
  const headers: Record<string, string> = { apikey: anonKey, Authorization: `Bearer ${anonKey}` };
  if (init.token) headers["x-vaani-session"] = init.token;
  if (init.json !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${functionsUrl}/assistant?action=${action}`, {
    method: "POST", headers, body: init.form ?? JSON.stringify(init.json ?? {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new AssistantError(body.error ?? "NETWORK", res.status);
  return body as T;
}

export async function getPublicSalon(slug: string): Promise<PublicSalon | null> {
  const { data, error } = await supabase.rpc("get_public_salon", { p_slug: slug });
  if (error) throw error;
  return (data as PublicSalon) ?? null;
}

export type RequestStatus = "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "NEEDS_INFO" | "ALTERNATIVE_SUGGESTED" | "EXPIRED" | "WITHDRAWN";

export interface TurnResponse { reply: string; language: Lang; mode: "AI" | "HUMAN"; actions: string[] }
export const startConversation = (salon_slug: string, language: Lang) =>
  call<{ token: string; conversation_id: string; welcome: string; language: Lang; voice_available: boolean }>("start", { json: { salon_slug, language } });
export interface ResumedChat {
  conversation_id: string; language: Lang; mode: "AI" | "HUMAN"; request_status: RequestStatus | null; voice_available: boolean; cursor: string;
  messages: { id: string; sender: "CUSTOMER" | "AI" | "STAFF" | "SYSTEM"; content: string; voice: boolean; created_at: string }[];
}
export const resumeConversation = (token: string) => call<ResumedChat>("resume", { token, json: {} });
export const sendMessage = (token: string, text: string, language: Lang) => call<TurnResponse>("message", { token, json: { text, language } });
export const pollMessages = (token: string, since: string) =>
  call<{ messages: { id: string; sender: string; content: string; created_at: string }[]; mode: string; request_status: RequestStatus | null; cursor: string }>("poll", { token, json: { since } });
export function sendVoice(token: string, audio: Blob, language: Lang, speak: boolean) {
  const form = new FormData();
  form.append("audio", audio, "speech.webm");
  form.append("language", language);
  form.append("consent", "true");
  form.append("speak", String(speak));
  return call<TurnResponse & { transcript: string; audio: string | null; audio_mime: string | null; error?: string }>("voice", { token, form });
}
