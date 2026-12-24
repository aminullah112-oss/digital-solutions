import { afterEach, describe, expect, it, vi } from "vitest";
import { normaliseForSpeech, tamilNumber, tamilTime } from "@shared/speech-text.ts";
import { elevenLabsStt, elevenLabsTts, speechFromEnv, withSpeechText, type TextToSpeech } from "@shared/speech.ts";
import { CHAT_TTL_MS, clearChat, loadChat, saveChat } from "@/features/assistant/chat-session";

describe("Tamil speech text", () => {
  it.each([
    [0, "பூஜ்ஜியம்"], [7, "ஏழு"], [11, "பதினொன்று"], [19, "பத்தொன்பது"], [21, "இருபத்தி ஒன்று"], [90, "தொண்ணூறு"],
    [100, "நூறு"], [105, "நூற்றி ஐந்து"], [250, "இருநூற்றி ஐம்பது"], [999, "தொள்ளாயிரத்து தொண்ணூற்றி ஒன்பது"],
    [1000, "ஆயிரம்"], [1250, "ஆயிரத்து இருநூற்றி ஐம்பது"], [2500, "இரண்டாயிரத்து ஐநூறு"], [10000, "பத்தாயிரம்"],
    [15000, "பதினைந்து ஆயிரம்"], [100000, "ஒரு லட்சம்"], [125000, "ஒரு லட்சத்து இருபத்தி ஐந்து ஆயிரம்"],
  ])("spells %i", (n, words) => expect(tamilNumber(n)).toBe(words));

  it("says times the way a Chennai receptionist does", () => {
    expect(tamilTime(10, 30, "A")).toBe("காலை பத்தரை மணி");
    expect(tamilTime(7, 0, "P")).toBe("இரவு ஏழு மணி");
    expect(tamilTime(2, 15, "p")).toBe("மதியம் இரண்டு மணி பதினைந்து நிமிடம்");
    expect(tamilTime(5, 45, "P")).toBe("மாலை ஐந்து மணி நாற்பத்தி ஐந்து நிமிடம்");
    expect(tamilTime(12, 0, "P")).toBe("மதியம் பன்னிரண்டு மணி");
  });

  it("rewrites a real Tamil reply (as formatted by Intl ta-IN) and keeps its punctuation", () => {
    expect(normaliseForSpeech("✅ **Beard Trim** ₹1,250 — டிசம்பர் 27, ஞாயிறு அன்று 10:30 AM. நன்றி!", "ta"))
      .toBe("Beard Trim ஆயிரத்து இருநூற்றி ஐம்பது ரூபாய் — டிசம்பர் இருபத்தி ஏழு, ஞாயிறு அன்று காலை பத்தரை மணி. நன்றி!");
  });

  it("reads long digit runs (phone numbers) digit by digit", () => {
    expect(normaliseForSpeech("அழைக்க 98765 43210 அல்லது 9876543210", "ta")).toContain("ஒன்பது எட்டு ஏழு ஆறு ஐந்து நான்கு மூன்று இரண்டு ஒன்று பூஜ்ஜியம்");
  });

  it("only touches money in English, which TTS engines already read well", () => {
    expect(normaliseForSpeech("Haircut is ₹500, see you at 10:30 am.", "en")).toBe("Haircut is 500 rupees, see you at 10:30 am.");
  });
});

describe("ElevenLabs providers", () => {
  afterEach(() => vi.unstubAllGlobals());
  const VOICE = "AbCdEf0123456789XyZw";

  it("TTS posts the text to the salon's voice with the key in xi-api-key, never in the URL", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const out = await elevenLabsTts("el-key", "DefaultVoice00001").synthesize("வணக்கம்", "ta", { voiceId: VOICE });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.elevenlabs.io/v1/text-to-speech/${VOICE}?output_format=mp3_44100_128`);
    expect(url).not.toContain("el-key");
    expect((init.headers as Record<string, string>)["xi-api-key"]).toBe("el-key");
    expect(JSON.parse(String(init.body))).toMatchObject({ text: "வணக்கம்", model_id: "eleven_multilingual_v2" });
    expect(out).toMatchObject({ mime: "audio/mpeg", provider: "elevenlabs" });
    expect(out.audio).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("TTS falls back to the platform voice, and refuses to call without a valid voice id", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([0]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await elevenLabsTts("k", "DefaultVoice00001").synthesize("hi", "en", { voiceId: null });
    expect(String(fetchMock.mock.calls[0][0])).toContain("/text-to-speech/DefaultVoice00001?");
    await expect(elevenLabsTts("k", null).synthesize("hi", "en")).rejects.toThrow(/voice id/);
    await expect(elevenLabsTts("k", "../../voices").synthesize("hi", "en")).rejects.toThrow(/voice id/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("TTS surfaces API errors with status, so the caller can fall back to a text-only reply", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"detail":"quota_exceeded"}', { status: 401 })));
    await expect(elevenLabsTts("k", VOICE).synthesize("hi", "en")).rejects.toThrow(/api.elevenlabs.io 401: .*quota_exceeded/);
  });

  it("STT sends the audio with model and language hint and maps the detected language", async () => {
    const fetchMock = vi.fn(async () => Response.json({ text: " நாளை பத்து மணிக்கு ", language_code: "tam" }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await elevenLabsStt("k").transcribe(new Blob([new Uint8Array(4)], { type: "audio/webm" }), { language: "ta" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const form = init.body as FormData;
    expect(url).toBe("https://api.elevenlabs.io/v1/speech-to-text");
    expect(form.get("model_id")).toBe("scribe_v1");
    expect(form.get("language_code")).toBe("ta");
    expect((form.get("file") as File).name).toBe("audio.webm");
    expect(r).toEqual({ text: "நாளை பத்து மணிக்கு", language: "ta", provider: "elevenlabs" });
  });
});

describe("speech provider selection", () => {
  const envOf = (o: Record<string, string>) => (k: string) => o[k];

  it("has no voice when no key is configured", () => {
    expect(speechFromEnv(envOf({}))).toEqual({ stt: null, tts: null });
    expect(speechFromEnv(envOf({ ELEVENLABS_API_KEY: "" }))).toEqual({ stt: null, tts: null });
  });

  it("uses the named provider, or any provider that has a key", async () => {
    const fetchMock = vi.fn(async (_u: string) => new Response(new Uint8Array([0])));
    vi.stubGlobal("fetch", fetchMock);
    const s = speechFromEnv(envOf({ SPEECH_TTS_PROVIDER: "elevenlabs", ELEVENLABS_API_KEY: "e", ELEVENLABS_VOICE_ID: "DefaultVoice00001", OPENAI_API_KEY: "o" }));
    await s.tts!.synthesize("hi", "en");
    expect(String(fetchMock.mock.calls[0][0])).toContain("api.elevenlabs.io");
    const fallback = speechFromEnv(envOf({ SPEECH_TTS_PROVIDER: "sarvam", OPENAI_API_KEY: "o" }));
    await fallback.tts!.synthesize("hi", "en");
    expect(String(fetchMock.mock.calls[1][0])).toContain("api.openai.com");
    vi.unstubAllGlobals();
  });

  it("normalises text before any provider sees it", async () => {
    const inner: TextToSpeech = { synthesize: vi.fn(async () => ({ audio: new Uint8Array(), mime: "audio/mpeg", provider: "x" })) };
    await withSpeechText(inner).synthesize("**₹500** at 7 PM 😊", "ta", { voiceId: "v" });
    expect(inner.synthesize).toHaveBeenCalledWith("ஐநூறு ரூபாய் at இரவு ஏழு மணி", "ta", { voiceId: "v" });
    await expect(withSpeechText(inner).synthesize("😊", "ta")).rejects.toThrow(/nothing to say/);
  });
});

describe("saved web chat", () => {
  const TOKEN = "x".repeat(43);
  it("round-trips, expires after the TTL and ignores corrupt data", () => {
    localStorage.clear();
    saveChat("glow", TOKEN, "ta", 1_000);
    expect(loadChat("glow", 2_000)).toEqual({ token: TOKEN, lang: "ta", savedAt: 1_000 });
    expect(loadChat("other", 2_000)).toBeNull();
    expect(loadChat("glow", 1_000 + CHAT_TTL_MS + 1)).toBeNull();
    expect(localStorage.getItem("salon-chat:glow")).toBeNull();
    localStorage.setItem("salon-chat:glow", "{not json");
    expect(loadChat("glow")).toBeNull();
    localStorage.setItem("salon-chat:glow", JSON.stringify({ token: "short", lang: "ta", savedAt: Date.now() }));
    expect(loadChat("glow")).toBeNull();
    saveChat("glow", TOKEN, "en");
    clearChat("glow");
    expect(loadChat("glow")).toBeNull();
  });
});
