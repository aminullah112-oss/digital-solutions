import type { LlmPort } from "./engine.ts";
import { INTENTS } from "./schemas.ts";
import { answerSystemPrompt, extractionSystemPrompt, extractionUserPrompt } from "./prompts.ts";
import { formatDate } from "./datetime.ts";

/** OpenAI Chat Completions with strict JSON-schema output. Server-side only. */
export interface OpenAIConfig {
  apiKey: string;
  model: string; // e.g. OPENAI_MODEL env; choose a current model that supports structured outputs
  baseUrl?: string;
  timeoutMs?: number;
}

const nullable = (t: string) => ({ type: [t, "null"] });
const SIGNAL_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["intent", "language", "customer_name", "phone", "service_id", "requested_date", "requested_time", "notes", "confirmation", "slot_choice"],
  properties: {
    intent: { type: ["string", "null"], enum: [...INTENTS, null] },
    language: { type: ["string", "null"], enum: ["ta", "en", null] },
    customer_name: nullable("string"),
    phone: nullable("string"),
    service_id: nullable("string"),
    requested_date: nullable("string"),
    requested_time: nullable("string"),
    notes: nullable("string"),
    confirmation: { type: ["string", "null"], enum: ["yes", "no", null] },
    slot_choice: nullable("integer"),
  },
};

async function chat(cfg: OpenAIConfig, body: Record<string, unknown>) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), cfg.timeoutMs ?? 15000);
  try {
    const res = await fetch(`${cfg.baseUrl ?? "https://api.openai.com/v1"}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: cfg.model, ...body }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`openai ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const json = await res.json();
    return json.choices?.[0]?.message?.content as string | undefined;
  } finally {
    clearTimeout(timer);
  }
}

export function openAiLlm(cfg: OpenAIConfig): LlmPort {
  return {
    async extract({ text, today, salon, state, history }) {
      const weekday = formatDate(today, "en").split(",")[0];
      const content = await chat(cfg, {
        messages: [
          { role: "system", content: extractionSystemPrompt(salon, today, weekday) },
          { role: "user", content: extractionUserPrompt(text, state, history) },
        ],
        response_format: { type: "json_schema", json_schema: { name: "turn_signal", strict: true, schema: SIGNAL_JSON_SCHEMA } },
      });
      if (!content) return null;
      const raw = JSON.parse(content);
      // Strip nulls so optional-field validation applies uniformly.
      return Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== null));
    },
    async answer({ question, lang, salon, history }) {
      return (await chat(cfg, {
        messages: [
          { role: "system", content: answerSystemPrompt(salon, lang) },
          ...history.slice(-6).map((m) => ({ role: m.role === "customer" ? "user" : "assistant", content: m.content })),
          { role: "user", content: question },
        ],
      }))?.trim() ?? null;
    },
  };
}
