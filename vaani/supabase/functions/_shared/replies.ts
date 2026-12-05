import type { CatalogService, Lang, SalonContext, Slot } from "./schemas.ts";
import { formatDate, formatDateTime, formatMoney, formatTime } from "./datetime.ts";

/**
 * Customer-facing copy. Every message exists in Tamil and English.
 * Booking-critical messages are templates (not free LLM text) so the assistant can never
 * claim a confirmation, invent a price or invent a slot.
 */

export function serviceName(s: Pick<CatalogService, "name_en" | "name_ta">, lang: Lang) {
  return lang === "ta" ? s.name_ta || s.name_en : s.name_en;
}

export function effectivePrice(s: CatalogService) {
  return s.promo_price ?? s.price;
}

export function priceLine(s: CatalogService, salon: SalonContext, lang: Lang) {
  const p = formatMoney(effectivePrice(s), salon.currency, lang);
  const was = s.promo_price != null ? ` (${lang === "ta" ? "வழக்கமான விலை" : "regular"} ${formatMoney(s.price, salon.currency, lang)})` : "";
  const dur = lang === "ta" ? `${s.duration_minutes} நிமிடம்` : `${s.duration_minutes} min`;
  return `• ${serviceName(s, lang)} — ${p}${was}, ${dur}`;
}

export type Persona = Pick<SalonContext, "assistant_owner_name_en" | "assistant_owner_name_ta">;

/**
 * How the assistant names itself. A salon can present it as "<owner>'s AI assistant", but the
 * "AI assistant" wording is always added here: customers are always told they are talking to an AI,
 * even when the reply is spoken in a cloned voice.
 */
export function assistantLabel(p: Persona, lang: Lang) {
  const en = p.assistant_owner_name_en?.trim() || null;
  const ta = p.assistant_owner_name_ta?.trim() || en;
  if (lang === "ta") return ta ? `${ta} அவர்களின் AI உதவியாளர்` : "வாணி, சலூனின் AI உதவியாளர்";
  return en ? `${en}'s AI assistant` : "Vaani, the salon's AI assistant";
}

export const R = {
  welcome: (salon: Pick<SalonContext, "name"> & Persona, lang: Lang) => lang === "ta"
    ? `வணக்கம்! ${salon.name}-க்கு வரவேற்கிறோம். நான் ${assistantLabel(salon, lang)}. முன்பதிவு, விலை அல்லது நேரம் பற்றி கேளுங்கள்.`
    : `Hello! Welcome to ${salon.name}. I'm ${assistantLabel(salon, lang)}. I can help with appointments, prices and timings.`,

  askService: (salon: SalonContext, lang: Lang) => {
    const names = salon.services.slice(0, 8).map((s) => serviceName(s, lang)).join(", ");
    return lang === "ta"
      ? `வணக்கம்! கண்டிப்பாக உதவுகிறேன். எந்த சேவை வேண்டும்? (${names})`
      : `Happy to help! Which service would you like? (${names})`;
  },
  unknownService: (salon: SalonContext, lang: Lang) => {
    const names = salon.services.slice(0, 8).map((s) => serviceName(s, lang)).join(", ");
    return lang === "ta"
      ? `மன்னிக்கவும், அந்த சேவை எங்கள் பட்டியலில் இல்லை. கிடைக்கும் சேவைகள்: ${names}. எதை தேர்வு செய்கிறீர்கள்?`
      : `Sorry, that service isn't on our menu. We offer: ${names}. Which one would you like?`;
  },
  askDate: (svc: string, lang: Lang) => lang === "ta"
    ? `${svc} — சரி. எந்த நாளில் வர விரும்புகிறீர்கள்?`
    : `${svc} — great. Which day would you like to come in?`,
  askTime: (date: string, lang: Lang, greet = false) => lang === "ta"
    ? `${greet ? "வணக்கம்! கண்டிப்பாக உதவுகிறேன். " : ""}${formatDate(date, lang)} எந்த நேரத்தில் வர விரும்புகிறீர்கள்?`
    : `${greet ? "Hello! Happy to help. " : ""}What time would you like to come on ${formatDate(date, lang)}?`,
  askName: (lang: Lang) => lang === "ta" ? "சரி. உங்கள் பெயர் மற்றும் மொபைல் எண்ணைச் சொல்லுங்கள்." : "Got it. May I have your name and mobile number?",
  askPhone: (name: string | null | undefined, lang: Lang) => lang === "ta"
    ? `நன்றி${name ? " " + name : ""}. உங்கள் மொபைல் எண்ணையும் சொல்லுங்கள்.`
    : `Thank you${name ? ", " + name : ""}. Please share your mobile number too.`,
  askNameOnly: (lang: Lang) => lang === "ta" ? "நன்றி. உங்கள் பெயரைச் சொல்லுங்கள்." : "Thanks. And your name, please?",
  invalidPhone: (lang: Lang) => lang === "ta"
    ? "அந்த எண் சரியாக இல்லை போல் தெரிகிறது. 10 இலக்க மொபைல் எண்ணை அனுப்புங்கள்."
    : "That number doesn't look right. Please send a 10-digit mobile number.",

  slotsOffer: (slots: Slot[], tz: string, lang: Lang, requestedTaken: boolean) => {
    const list = slots.map((s, i) => `${i + 1}. ${formatTime(s.starts_at, tz, lang)}`).join("\n");
    if (lang === "ta") {
      return `${requestedTaken ? "மன்னிக்கவும், அந்த நேரம் கிடைக்கவில்லை. " : ""}கிடைக்கும் நேரங்கள்:\n${list}\nஎந்த நேரம் சரி? (எண் அல்லது நேரத்தை சொல்லுங்கள்)`;
    }
    return `${requestedTaken ? "Sorry, that time isn't available. " : ""}Available times:\n${list}\nWhich one suits you? (reply with the number or a time)`;
  },
  noSlotsThatDay: (date: string, lang: Lang) => lang === "ta"
    ? `மன்னிக்கவும், ${formatDate(date, lang)} அன்று இடம் இல்லை. வேறு நாள் சொல்லுங்கள்.`
    : `Sorry, we're fully booked or closed on ${formatDate(date, lang)}. Could you pick another day?`,
  dateOutOfRange: (lang: Lang) => lang === "ta"
    ? "அந்த தேதிக்கு இப்போது முன்பதிவு எடுக்க முடியாது. வேறு தேதி சொல்லுங்கள்."
    : "We can't take bookings for that date. Please choose another date.",

  confirmSummary: (p: { service: string; when: string; name: string; phone: string; price: string }, lang: Lang) => lang === "ta"
    ? `உங்கள் விவரங்களை சரிபார்க்கவும்:\n• சேவை: ${p.service}\n• நேரம்: ${p.when}\n• பெயர்: ${p.name}\n• மொபைல்: ${p.phone}\n• மதிப்பிடப்பட்ட கட்டணம்: ${p.price}\nஇந்த முன்பதிவு கோரிக்கையை அனுப்பலாமா? (சரி / இல்லை)`
    : `Please check your details:\n• Service: ${p.service}\n• Time: ${p.when}\n• Name: ${p.name}\n• Mobile: ${p.phone}\n• Estimated price: ${p.price}\nShall I send this appointment request? (yes / no)`,
  whatToChange: (lang: Lang) => lang === "ta"
    ? "சரி, எதை மாற்ற வேண்டும்? (சேவை, நாள், நேரம், பெயர் அல்லது மொபைல்)"
    : "No problem. What would you like to change? (service, day, time, name or mobile)",
  submitted: (lang: Lang) => lang === "ta"
    ? "உங்கள் முன்பதிவு கோரிக்கை பெறப்பட்டது. எங்கள் salon குழு உறுதிப்படுத்தியதும் உங்களுக்கு தகவல் அனுப்பப்படும்."
    : "Your appointment request has been received. Our salon team will notify you once it is approved.",
  slotJustTaken: (lang: Lang) => lang === "ta"
    ? "மன்னிக்கவும், அந்த நேரம் இப்போதுதான் நிரம்பிவிட்டது. வேறு நேரம் தேர்வு செய்யலாமா?"
    : "Sorry, that time was just taken. Shall we pick another time?",

  priceList: (salon: SalonContext, lang: Lang) => (lang === "ta" ? "எங்கள் விலைப்பட்டியல்:\n" : "Our prices:\n") +
    salon.services.map((s) => priceLine(s, salon, lang)).join("\n") +
    (lang === "ta" ? "\nமுன்பதிவு செய்ய வேண்டுமா?" : "\nWould you like to book?"),
  priceOne: (s: CatalogService, salon: SalonContext, lang: Lang) => priceLine(s, salon, lang).slice(2) +
    (lang === "ta" ? "\nமுன்பதிவு செய்ய வேண்டுமா?" : "\nWould you like to book it?"),
  discountNeedsApproval: (lang: Lang) => lang === "ta"
    ? "தள்ளுபடி மற்றும் சிறப்பு விலைகளை எங்கள் salon குழு தான் முடிவு செய்யும். உங்கள் கோரிக்கையை அவர்களுக்கு அனுப்புகிறேன்."
    : "Discounts and special prices are decided by our salon team. I'll pass your request to them.",

  askPhoneForLookup: (lang: Lang) => lang === "ta"
    ? "உங்கள் முன்பதிவைக் கண்டுபிடிக்க, பதிவு செய்த மொபைல் எண்ணைச் சொல்லுங்கள்."
    : "To find your appointment, please share the mobile number you booked with.",
  noAppointments: (lang: Lang) => lang === "ta"
    ? "இந்த எண்ணில் வரவிருக்கும் முன்பதிவு எதுவும் இல்லை. புதிய முன்பதிவு செய்யலாமா?"
    : "I couldn't find any upcoming appointments for this number. Would you like to book one?",
  statusLine: (svc: string, when: string, status: string, lang: Lang) => {
    const map: Record<string, [string, string]> = {
      PENDING_APPROVAL: ["salon குழுவின் ஒப்புதலுக்காக காத்திருக்கிறது", "awaiting approval from the salon team"],
      APPROVED: ["உறுதிப்படுத்தப்பட்டது ✅", "confirmed by the salon ✅"],
      RESCHEDULE_REQUESTED: ["நேர மாற்றம் ஒப்புதலுக்காக காத்திருக்கிறது", "time change awaiting approval"],
      NEEDS_INFO: ["salon குழு கூடுதல் விவரம் கேட்டுள்ளது", "the salon team needs more information"],
      ALTERNATIVE_SUGGESTED: ["salon குழு வேறு நேரம் பரிந்துரைத்துள்ளது", "the salon suggested another time"],
    };
    const [ta, en] = map[status] ?? [status, status];
    return `• ${svc}, ${when}: ${lang === "ta" ? ta : en}`;
  },
  whichAppointment: (lines: string[], lang: Lang) => (lang === "ta" ? "எந்த முன்பதிவு?\n" : "Which appointment?\n") + lines.join("\n"),
  confirmCancel: (svc: string, when: string, lang: Lang) => lang === "ta"
    ? `${svc}, ${when} — இந்த முன்பதிவை ரத்து செய்ய கோரிக்கை அனுப்பலாமா? (சரி / இல்லை)`
    : `${svc} on ${when} — shall I send a cancellation request? (yes / no)`,
  cancelSubmitted: (lang: Lang) => lang === "ta"
    ? "உங்கள் ரத்து கோரிக்கை அனுப்பப்பட்டது. salon குழு உறுதிப்படுத்தியதும் தகவல் அனுப்பப்படும்."
    : "Your cancellation request has been sent. The salon team will confirm it shortly.",
  withdrawn: (lang: Lang) => lang === "ta"
    ? "உங்கள் முன்பதிவு கோரிக்கை திரும்பப் பெறப்பட்டது."
    : "Your pending appointment request has been withdrawn.",
  askNewTime: (lang: Lang) => lang === "ta" ? "எந்த நாள், எந்த நேரத்திற்கு மாற்ற வேண்டும்?" : "Which day and time would you like instead?",
  confirmReschedule: (svc: string, from: string, to: string, lang: Lang) => lang === "ta"
    ? `${svc}: ${from} → ${to}. இந்த நேர மாற்ற கோரிக்கையை அனுப்பலாமா? (சரி / இல்லை)`
    : `${svc}: ${from} → ${to}. Shall I send this reschedule request? (yes / no)`,
  rescheduleSubmitted: (lang: Lang) => lang === "ta"
    ? "நேர மாற்ற கோரிக்கை அனுப்பப்பட்டது. ஒப்புதல் கிடைக்கும் வரை உங்கள் பழைய நேரம் மாறாது."
    : "Your reschedule request has been sent. Your current time stays booked until the salon approves the change.",
  cannotChange: (lang: Lang) => lang === "ta"
    ? "இந்த முன்பதிவை இப்போது மாற்ற முடியாது. உங்களை எங்கள் குழுவுடன் இணைக்கிறேன்."
    : "This appointment can't be changed online right now. I'll connect you with our team.",
  alternativeAccepted: (lang: Lang) => lang === "ta"
    ? "நன்றி! புதிய நேரத்தை salon குழுவிற்கு அனுப்பினேன். உறுதிப்படுத்தியதும் தகவல் அனுப்பப்படும்."
    : "Thanks! I've sent the new time to the salon team. You'll be notified once it's approved.",

  handoff: (lang: Lang) => lang === "ta"
    ? "சரி, எங்கள் salon குழுவில் ஒருவர் விரைவில் உங்களுடன் பேசுவார். தயவுசெய்து காத்திருக்கவும்."
    : "Sure — a member of our salon team will reply to you here shortly.",
  notUnderstood: (lang: Lang) => lang === "ta"
    ? "மன்னிக்கவும், புரியவில்லை. முன்பதிவு, விலை, நேர மாற்றம் அல்லது ரத்து பற்றி கேட்கலாம்."
    : "Sorry, I didn't quite get that. I can help you book, check prices, reschedule or cancel.",
  offerHuman: (lang: Lang) => lang === "ta"
    ? "எங்கள் குழுவில் ஒருவருடன் பேச விரும்பினால் 'staff' என்று அனுப்புங்கள்."
    : "If you'd like to talk to a person, just say 'staff'.",
  hours: (salon: SalonContext, lang: Lang) => {
    const dayNames = lang === "ta"
      ? ["ஞாயிறு", "திங்கள்", "செவ்வாய்", "புதன்", "வியாழன்", "வெள்ளி", "சனி"]
      : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const byDay = new Map<number, string[]>();
    for (const h of salon.hours) {
      const arr = byDay.get(h.weekday) ?? [];
      arr.push(`${h.opens_at.slice(0, 5)}–${h.closes_at.slice(0, 5)}`);
      byDay.set(h.weekday, arr);
    }
    const lines = [0, 1, 2, 3, 4, 5, 6].map((d) => `${dayNames[d]}: ${byDay.get(d)?.join(", ") ?? (lang === "ta" ? "விடுமுறை" : "Closed")}`);
    const addr = salon.address ? `\n${lang === "ta" ? "முகவரி" : "Address"}: ${salon.address}` : "";
    const phone = salon.phone ? `\n${lang === "ta" ? "தொலைபேசி" : "Phone"}: ${salon.phone}` : "";
    return `${lang === "ta" ? "எங்கள் நேரம்" : "Our hours"}:\n${lines.join("\n")}${addr}${phone}`;
  },
  aiPaused: (lang: Lang) => lang === "ta"
    ? "உங்கள் செய்தி எங்கள் குழுவுக்கு அனுப்பப்பட்டது."
    : "Your message has been passed to our team.",
};

export function whenText(startsAt: string, tz: string, lang: Lang) {
  return formatDateTime(startsAt, tz, lang);
}
