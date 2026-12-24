import type { Lang } from "./schemas.ts";
import { normaliseForSpeech } from "./speech-text.ts";

/**
 * Speech provider abstraction. Swap providers with SPEECH_STT_PROVIDER / SPEECH_TTS_PROVIDER
 * without touching callers.
 *
 * Provider notes (see docs/architecture/speech.md):
 *  - OpenAI gpt-4o-transcribe handles Tamil but with a high error rate on Dravidian languages;
 *    OpenAI TTS voices are English-centric and read Tamil with a foreign accent.
 *  - Sarvam (Saaras/Saarika STT, Bulbul TTS) is built for Indian languages incl. Tamil and
 *    code-mixed Tanglish. Recommended for production Tamil voice once verified with a real key.
 *  - ElevenLabs (multilingual v2 TTS, Scribe STT) supports Tamil and voice cloning; a salon's
 *    cloned voice is picked per call through `voiceId` (salon_settings.tts_voice_id).
 */
export interface TranscriptionResult { text: string; language: Lang | null; provider: string }
export interface SpeechToText { transcribe(audio: Blob, opts: { language?: Lang | null }): Promise<TranscriptionResult> }
export interface SynthesisOptions { voiceId?: string | null }
export interface TextToSpeech {
  synthesize(text: string, lang: Lang, opts?: SynthesisOptions): Promise<{ audio: Uint8Array; mime: string; provider: string }>;
}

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

// Built from ElevenLabs' public REST API; the docs host is unreachable from the build environment,
// so verify with a real key before go-live (docs/HANDOVER.md, voice section).
export const ELEVENLABS_API = "https://api.elevenlabs.io/v1";
const VOICE_ID_RE = /^[A-Za-z0-9]{10,40}$/;

export function elevenLabsTts(apiKey: string, defaultVoiceId?: string | null, model = "eleven_multilingual_v2"): TextToSpeech {
  return {
    async synthesize(text, _lang, opts) {
      const voiceId = opts?.voiceId || defaultVoiceId;
      if (!voiceId || !VOICE_ID_RE.test(voiceId)) throw new Error("elevenlabs tts: no valid voice id configured");
      const res = await timedFetch(`${ELEVENLABS_API}/text-to-speech/${voiceId}?output_format=mp3_44100_128`, {
        method: "POST",
        headers: { "xi-api-key": apiKey, "Content-Type": "application/json", Accept: "audio/mpeg" },
        // No language_code: multilingual v2 detects the language from the text, and not every
        // model accepts the field.
        body: JSON.stringify({
          text, model_id: model,
          voice_settings: { stability: 0.5, similarity_boost: 0.8, style: 0, use_speaker_boost: true },
        }),
      });
      return { audio: new Uint8Array(await res.arrayBuffer()), mime: "audio/mpeg", provider: "elevenlabs" };
    },
  };
}

export function elevenLabsStt(apiKey: string, model = "scribe_v1"): SpeechToText {
  return {
    async transcribe(audio, { language }) {
      const form = new FormData();
      form.append("file", audio, "audio" + extFor(audio.type));
      form.append("model_id", model);
      if (language) form.append("language_code", language);
      form.append("tag_audio_events", "false");
      const res = await timedFetch(`${ELEVENLABS_API}/speech-to-text`, {
        method: "POST", headers: { "xi-api-key": apiKey }, body: form,
      });
      const json = await res.json();
      return { text: String(json.text ?? "").trim(), language: langFromCode(json.language_code) ?? language ?? null, provider: "elevenlabs" };
    },
  };
}

/** Every provider gets speech-ready text: Tamil numbers and times spelled out, markdown and emoji removed. */
export function withSpeechText(tts: TextToSpeech): TextToSpeech {
  return {
    synthesize: async (text, lang, opts) => {
      const spoken = normaliseForSpeech(text, lang).slice(0, MAX_TTS_CHARS);
      if (!spoken) throw new Error("tts: nothing to say");
      return tts.synthesize(spoken, lang, opts);
    },
  };
}
const MAX_TTS_CHARS = 2500; // a receptionist reply is a few sentences; also caps per-character billing

function extFor(mime: string) {
  if (mime.includes("ogg")) return ".ogg";
  if (mime.includes("webm")) return ".webm";
  if (mime.includes("mp4") || mime.includes("m4a") || mime.includes("aac")) return ".m4a";
  if (mime.includes("wav")) return ".wav";
  if (mime.includes("mpeg")) return ".mp3";
  return ".ogg";
}

/**
 * Picks providers from env. The named provider is used when its key is set; otherwise the first
 * provider with a key, so a missing key degrades to another provider rather than to no voice.
 */
export function speechFromEnv(env: (k: string) => string | undefined): { stt: SpeechToText | null; tts: TextToSpeech | null } {
  const v = (k: string) => env(k) || undefined; // empty strings count as unset
  const oai = v("OPENAI_API_KEY"), sarvam = v("SARVAM_API_KEY"), el = v("ELEVENLABS_API_KEY");
  const sttMake: Record<string, (() => SpeechToText) | null> = {
    elevenlabs: el ? () => elevenLabsStt(el, v("ELEVENLABS_STT_MODEL")) : null,
    sarvam: sarvam ? () => sarvamStt(sarvam, v("SARVAM_STT_MODEL")) : null,
    openai: oai ? () => openAiStt(oai, v("OPENAI_STT_MODEL")) : null,
  };
  const ttsMake: Record<string, (() => TextToSpeech) | null> = {
    // ElevenLabs TTS without any voice id would fail every call, so it only counts when the key is set;
    // a per-salon voice id can still arrive at call time.
    elevenlabs: el ? () => elevenLabsTts(el, v("ELEVENLABS_VOICE_ID"), v("ELEVENLABS_TTS_MODEL")) : null,
    sarvam: sarvam ? () => sarvamTts(sarvam, v("SARVAM_TTS_MODEL"), v("SARVAM_TTS_SPEAKER")) : null,
    openai: oai ? () => openAiTts(oai, v("OPENAI_TTS_MODEL"), v("OPENAI_TTS_VOICE")) : null,
  };
  const pick = <T,>(table: Record<string, (() => T) | null>, want: string | undefined) =>
    (want && table[want]?.()) || Object.values(table).find(Boolean)?.() || null;
  const tts = pick(ttsMake, v("SPEECH_TTS_PROVIDER"));
  return { stt: pick(sttMake, v("SPEECH_STT_PROVIDER")), tts: tts ? withSpeechText(tts) : null };
}
