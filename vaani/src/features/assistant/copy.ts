import type { Lang } from "@/types/db";

export const COPY: Record<Lang, Record<string, string>> = {
  ta: {
    chooseLanguage: "மொழியைத் தேர்ந்தெடுக்கவும்",
    placeholder: "உங்கள் செய்தியை எழுதுங்கள்…",
    send: "அனுப்பு",
    listening: "கேட்கிறேன்… முடிந்ததும் மீண்டும் அழுத்தவும்",
    thinking: "யோசிக்கிறேன்…",
    stop: "நிறுத்து",
    micStart: "பேச அழுத்தவும்",
    micStop: "பதிவை நிறுத்து",
    voiceOff: "குரல் பதில் அணை",
    voiceOn: "குரல் பதில் இயக்கு",
    consentTitle: "குரல் பதிவு அனுமதி",
    consentBody: "நீங்கள் பேசுவது எழுத்தாக மாற்றப்பட பாதுகாப்பான சர்வருக்கு அனுப்பப்படும். ஒலிப்பதிவு சேமிக்கப்படாது; உரை மட்டும் உங்கள் முன்பதிவுக்காக salon-ல் வைக்கப்படும். தொடரலாமா?",
    consentAgree: "சம்மதிக்கிறேன்",
    consentDecline: "எழுத்தில் தொடர்கிறேன்",
    micDenied: "மைக்ரோஃபோன் அனுமதி இல்லை. எழுத்தில் தொடரலாம்.",
    voiceUnavailable: "குரல் சேவை இப்போது கிடைக்கவில்லை. எழுத்தில் தொடரலாம்.",
    notUnderstood: "சரியாகக் கேட்கவில்லை. மீண்டும் பேசுங்கள் அல்லது எழுதுங்கள்.",
    error: "இணைப்பில் சிக்கல். மீண்டும் முயற்சிக்கவும்.",
    requestTitle: "முன்பதிவு கோரிக்கை",
    requestPending: "சலூன் குழுவின் ஒப்புதலுக்காக காத்திருக்கிறது",
    requestApproved: "சலூன் உறுதிசெய்துள்ளது",
    requestRejected: "இந்த நேரம் கிடைக்கவில்லை. மேலே உள்ள சலூன் செய்தியைப் பார்க்கவும்.",
    requestReplied: "சலூன் பதில் அனுப்பியுள்ளது. மேலே உள்ள செய்தியைப் பார்க்கவும்.",
    requestClosed: "இந்தக் கோரிக்கை மூடப்பட்டது",
    human: "salon குழுவுடன் இணைக்கப்பட்டுள்ளீர்கள்",
    privacy: "இந்த உரையாடல் உங்கள் முன்பதிவைக் கையாள மட்டுமே பயன்படுத்தப்படும்.",
    limit: "இந்த உரையாடலின் வரம்பை அடைந்துவிட்டீர்கள். புதிய உரையாடலைத் தொடங்குங்கள்.",
    newChat: "புதிய உரையாடல்",
  },
  en: {
    chooseLanguage: "Choose your language",
    placeholder: "Type your message…",
    send: "Send",
    listening: "Listening… tap again when you're done",
    thinking: "Thinking…",
    stop: "Stop",
    micStart: "Tap to speak",
    micStop: "Stop recording",
    voiceOff: "Mute voice replies",
    voiceOn: "Turn on voice replies",
    consentTitle: "Voice recording consent",
    consentBody: "Your speech is sent to a secure server to be converted to text. The audio recording is not stored; only the text is kept by the salon to handle your booking. Continue?",
    consentAgree: "I agree",
    consentDecline: "I'll type instead",
    micDenied: "Microphone access was blocked. You can keep typing.",
    voiceUnavailable: "Voice isn't available right now. You can keep typing.",
    notUnderstood: "I couldn't hear that clearly. Please try again or type.",
    error: "Connection problem. Please try again.",
    requestTitle: "Appointment request",
    requestPending: "Awaiting approval from the salon team",
    requestApproved: "Confirmed by the salon",
    requestRejected: "This time isn't available. Please see the salon's message above.",
    requestReplied: "The salon has replied. Please see the message above.",
    requestClosed: "This request is closed",
    human: "You're now chatting with the salon team",
    privacy: "This conversation is used only to handle your booking.",
    limit: "This chat has reached its limit. Please start a new chat.",
    newChat: "New chat",
  },
};

export interface AssistantPersona { owner_name_en?: string | null; owner_name_ta?: string | null }

/**
 * Mirrors assistantLabel() in supabase/functions/_shared/replies.ts. The "AI assistant" wording is
 * always added, so customers are told they are talking to an AI whatever name the salon sets.
 */
export function assistantLabel(p: AssistantPersona | null | undefined, lang: Lang) {
  const en = p?.owner_name_en?.trim() || null;
  const ta = p?.owner_name_ta?.trim() || en;
  if (lang === "ta") return ta ? `${ta} அவர்களின் AI உதவியாளர்` : "வாணி, சலூனின் AI உதவியாளர்";
  return en ? `${en}'s AI assistant` : "Vaani, the salon's AI assistant";
}

export function speakingLabel(p: AssistantPersona | null | undefined, lang: Lang) {
  return lang === "ta" ? `${assistantLabel(p, lang)} பேசுகிறார்` : `${assistantLabel(p, lang)} is speaking`;
}
