import type { Lang } from "./schemas.ts";

/**
 * Speech provider abstraction. Swap providers with SPEECH_STT_PROVIDER / SPEECH_TTS_PROVIDER
 * without touching callers.
 *
 * Provider notes (see docs/architecture/speech.md):
 *  - OpenAI gpt-4o-transcribe handles Tamil but with a high error rate on Dravidian languages;
 *    OpenAI TTS voices are English-centric and read Tamil with a foreign accent.
 *  - Sarvam (Saaras/Saarika STT, Bulbul TTS) is built for Indian languages incl. Tamil and
 *    code-mixed Tanglish. Recommended for production Tamil voice once verified with a real key.
 */
export interface TranscriptionResult { text: string; language: Lang | null; provider: string }
export interface SpeechToText { transcribe(audio: Blob, opts: { language?: Lang | null }): Promise<TranscriptionResult> }
export interface TextToSpeech { synthesize(text: string, lang: Lang): Promise<{ audio: Uint8Array; mime: string; provider: string }> }

const FETCH_TIMEOUT_MS = 30000;
async function timedFetch(url: string, init: RequestInit) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}: ${(await res.text()).slice(0, 300)}`);
    return res;
  } finally {
    clearTimeout(timer);
  }
}

function langFromCode(code: unknown): Lang | null {
  const c = String(code ?? "").toLowerCase();
  if (c.startsWith("ta") || c === "tamil") return "ta";
  if (c.startsWith("en") || c === "english") return "en";
  return null;
}

export function openAiStt(apiKey: string, model = "gpt-4o-transcribe"): SpeechToText {
  return {
    async transcribe(audio, { language }) {
      const form = new FormData();
      form.append("file", audio, "audio" + extFor(audio.type));
      form.append("model", model);
      if (language) form.append("language", language);
      // Prompt nudges the model to keep Tamil script and salon vocabulary.
      form.append("prompt", "Salon booking conversation in Tamil or English. ஹேர் கட், ஃபேஷியல், தாடி, நாளைக்கு, மணிக்கு.");
      const res = await timedFetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form,
      });
      const json = await res.json();
      return { text: String(json.text ?? "").trim(), language: language ?? null, provider: "openai" };
    },
  };
}

export function openAiTts(apiKey: string, model = "gpt-4o-mini-tts", voice = "shimmer"): TextToSpeech {
  return {
    async synthesize(text, lang) {
      const res = await timedFetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model, voice, input: text, response_format: "mp3",
          instructions: lang === "ta" ? "Speak natural, warm Tamil as spoken in Chennai. Friendly receptionist." : "Warm, friendly salon receptionist with an Indian English accent.",
        }),
      });
      return { audio: new Uint8Array(await res.arrayBuffer()), mime: "audio/mpeg", provider: "openai" };
    },
  };
}

// UNVERIFIED against live API in this build (docs host unreachable from the build environment).
// Request shapes follow Sarvam's published REST API; run tests/integration/providers.live.test.ts with a key.
export function sarvamStt(apiKey: string, model = "saarika:v2.5"): SpeechToText {
  return {
    async transcribe(audio, { language }) {
      const form = new FormData();
      form.append("file", audio, "audio" + extFor(audio.type));
      form.append("model", model);
      form.append("language_code", language === "ta" ? "ta-IN" : language === "en" ? "en-IN" : "unknown");
      const res = await timedFetch("https://api.sarvam.ai/speech-to-text", {
        method: "POST", headers: { "api-subscription-key": apiKey }, body: form,
      });
      const json = await res.json();
      return { text: String(json.transcript ?? "").trim(), language: langFromCode(json.language_code) ?? language ?? null, provider: "sarvam" };
    },
  };
}

export function sarvamTts(apiKey: string, model = "bulbul:v2", speaker = "anushka"): TextToSpeech {
  return {
    async synthesize(text, lang) {
      const res = await timedFetch("https://api.sarvam.ai/text-to-speech", {
        method: "POST",
        headers: { "api-subscription-key": apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({ text, target_language_code: lang === "ta" ? "ta-IN" : "en-IN", speaker, model }),
      });
      const json = await res.json();
      const b64 = json.audios?.[0];
      if (!b64) throw new Error("sarvam tts: empty response");
      const bin = atob(b64);
      return { audio: Uint8Array.from(bin, (c) => c.charCodeAt(0)), mime: "audio/wav", provider: "sarvam" };
    },
  };
}

function extFor(mime: string) {
  if (mime.includes("ogg")) return ".ogg";
  if (mime.includes("webm")) return ".webm";
  if (mime.includes("mp4") || mime.includes("m4a") || mime.includes("aac")) return ".m4a";
  if (mime.includes("wav")) return ".wav";
  if (mime.includes("mpeg")) return ".mp3";
  return ".ogg";
}

export function speechFromEnv(env: (k: string) => string | undefined): { stt: SpeechToText | null; tts: TextToSpeech | null } {
  const sttP = env("SPEECH_STT_PROVIDER") ?? "openai";
  const ttsP = env("SPEECH_TTS_PROVIDER") ?? "openai";
  const oai = env("OPENAI_API_KEY");
  const sarvam = env("SARVAM_API_KEY");
  const stt = sttP === "sarvam" && sarvam ? sarvamStt(sarvam, env("SARVAM_STT_MODEL")) : oai ? openAiStt(oai, env("OPENAI_STT_MODEL")) : null;
  const tts = ttsP === "sarvam" && sarvam ? sarvamTts(sarvam, env("SARVAM_TTS_MODEL"), env("SARVAM_TTS_SPEAKER")) : oai ? openAiTts(oai, env("OPENAI_TTS_MODEL"), env("OPENAI_TTS_VOICE")) : null;
  return { stt, tts };
}
