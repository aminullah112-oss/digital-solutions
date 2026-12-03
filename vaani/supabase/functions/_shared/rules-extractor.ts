import type { CatalogService, Intent, TurnSignal } from "./schemas.ts";
import { addDays, weekdayOf } from "./datetime.ts";
import { containsAny, detectLanguage, hasTamilScript, matchesPhrase, normalize } from "./text.ts";

/**
 * Deterministic extractor for Tamil (script), Tanglish and English.
 * Used on its own when no LLM is configured, and always as a cross-check that fills gaps in
 * LLM output. It never guesses a service that is not in the salon catalogue.
 */

const INTENT_PHRASES: Record<Intent, string[]> = {
  HUMAN_HANDOFF: [
    "human", "real person", "receptionist", "talk to someone", "speak to someone", "talk to staff", "speak to staff",
    "call me", "manager", "owner",
    "aal kitta", "aalu kitta", "staff kitta", "manager kitta", "pesanum", "yaaravathu",
    "மனிதர்", "ரிசப்ஷன்", "ரிசெப்ஷன்", "ஆள்கிட்ட", "ஆள் கிட்ட", "யாராவது", "பேசணும்", "பேச வேண்டும்", "மேனேஜர்",
  ],
  CANCEL_APPOINTMENT: [
    "cancel", "cancellation", "call off", "won't come", "cannot come", "can't come",
    "varamudiyadhu", "vara mudiyadhu", "vara mudiyathu",
    "ரத்து", "கேன்சல்", "வர முடியாது", "வரமுடியாது",
  ],
  RESCHEDULE_APPOINTMENT: [
    "reschedule", "change the time", "change my appointment", "change time", "postpone", "prepone", "another time", "move my",
    "maathanum", "mathanum", "maatha", "matha", "vera time", "vera neram",
    "மாற்ற", "மாத்த", "நேரத்தை மாற்ற", "வேற நேரம்", "வேறு நேரம்", "தள்ளி",
  ],
  APPOINTMENT_STATUS: [
    "confirmed", "is my appointment", "status", "booking status", "did you confirm", "approved",
    "confirm aacha", "confirm aaga", "confirm achu", "confirm aachu", "confirm ah",
    "உறுதி ஆச்சா", "உறுதியா", "கன்ஃபர்ம் ஆச்சா", "கன்பார்ம் ஆச்சா", "உறுதி செய்யப்பட்டதா", "நிலை",
  ],
  SERVICE_PRICE: [
    "price", "prices", "rate", "rates", "cost", "how much", "charges", "charge", "fees", "price list", "menu",
    "evlo", "evvalavu", "evalo", "enna rate", "rate enna",
    "விலை", "எவ்வளவு", "கட்டணம்", "ரேட்", "எவ்ளோ",
  ],
  CHECK_AVAILABILITY: [
    "available", "availability", "free slot", "free slots", "any slot", "slots",
    "slot irukka", "slot iruka", "free ah", "kidaikkuma", "kidaikuma",
    "இடம் இருக்கா", "ஸ்லாட்", "கிடைக்குமா", "ப்ரீயா", "free-ஆ",
  ],
  BOOK_APPOINTMENT: [
    "book", "booking", "appointment", "reserve", "schedule", "want a", "need a", "i want", "i need", "come for",
    "pannanum", "pannunga", "venum", "vendum", "varanum", "varalaama", "panna",
    "புக்", "முன்பதிவு", "அப்பாயின்ட்மெண்ட்", "அப்பாய்ண்ட்மெண்ட்", "பண்ணணும்", "பண்ண வேண்டும்", "வேணும்", "வேண்டும்", "வரணும்", "வர வேண்டும்", "வர விரும்பு",
  ],
  GENERAL_ENQUIRY: [
    "timing", "timings", "hours", "open today", "address", "location", "where", "parking", "contact",
    "enga", "eppo open", "neram",
    "நேரம்", "முகவரி", "எங்கே", "எங்க", "திறந்து",
  ],
};

// Precedence: specific intents beat generic booking words ("cancel my booking" is a cancel).
const INTENT_ORDER: Intent[] = [
  "HUMAN_HANDOFF", "CANCEL_APPOINTMENT", "RESCHEDULE_APPOINTMENT", "APPOINTMENT_STATUS",
  "SERVICE_PRICE", "CHECK_AVAILABILITY", "BOOK_APPOINTMENT", "GENERAL_ENQUIRY",
];

// Generic vocabulary mapped onto catalogue services by English keyword in the service name.
const SERVICE_SYNONYMS: { key: RegExp; phrases: string[] }[] = [
  { key: /hair\s*cut|cutting/i, phrases: ["haircut", "hair cut", "hair-cut", "cutting", "trim my hair", "mudi vettu", "mudi vetta", "mudi vettanum", "ஹேர் கட்", "ஹேர்கட்", "முடி வெட்ட", "முடிவெட்ட", "கட்டிங்"] },
  { key: /beard|shave/i, phrases: ["beard", "beard trim", "shave", "shaving", "thaadi", "thadi", "தாடி", "ஷேவ்", "ஷேவிங்"] },
  { key: /facial/i, phrases: ["facial", "face clean", "ஃபேஷியல்", "பேஷியல்", "பேசியல்"] },
  { key: /wash|shampoo/i, phrases: ["hair wash", "head wash", "shampoo", "thalai kuliyal", "தலை கழுவ", "ஹேர் வாஷ்", "ஷாம்பு"] },
  { key: /colou?r|dye|henna/i, phrases: ["colour", "color", "colouring", "coloring", "hair dye", "dye", "henna", "கலர்", "கலரிங்", "டை", "மருதாணி"] },
  { key: /bridal|bride|wedding/i, phrases: ["bridal", "bride", "wedding makeup", "kalyanam", "marriage makeup", "மணப்பெண்", "பிரைடல்", "கல்யாண"] },
  { key: /make\s*-?up/i, phrases: ["makeup", "make up", "make-up", "மேக்கப்"] },
  { key: /spa|massage/i, phrases: ["spa", "massage", "head massage", "ஸ்பா", "மசாஜ்"] },
  { key: /thread|eyebrow/i, phrases: ["threading", "eyebrow", "புருவம்", "த்ரெடிங்"] },
  { key: /wax/i, phrases: ["waxing", "wax", "வாக்சிங்"] },
  { key: /pedicure/i, phrases: ["pedicure", "பெடிக்யூர்"] },
  { key: /manicure/i, phrases: ["manicure", "மெனிக்யூர்"] },
];

export function matchService(text: string, services: CatalogService[]): CatalogService | null {
  const t = normalize(text);
  const compact = t.replace(/\s+/g, "");
  let best: { s: CatalogService; score: number } | null = null;
  for (const s of services) {
    const own = [s.name_en, s.name_ta ?? "", ...(s.aliases ?? [])].filter(Boolean);
    let score = 0;
    for (const phrase of own) {
      const p = normalize(phrase);
      if (!p) continue;
      if (matchesPhrase(t, p) || (p.length >= 5 && compact.includes(p.replace(/\s+/g, "")))) {
        score = Math.max(score, 10 + p.length);
      }
    }
    if (score === 0) {
      for (const syn of SERVICE_SYNONYMS) {
        if (syn.key.test(s.name_en) && containsAny(t, syn.phrases)) score = Math.max(score, 5);
      }
    }
    if (score > 0 && (!best || score > best.score)) best = { s, score };
  }
  return best?.s ?? null;
}

export function detectIntent(text: string): Intent | null {
  const t = normalize(text);
  for (const intent of INTENT_ORDER) {
    if (containsAny(t, INTENT_PHRASES[intent])) return intent;
  }
  return null;
}

// ------------------------------------------------------------------ dates
const WEEKDAYS: { day: number; words: string[] }[] = [
  { day: 0, words: ["sunday", "sun", "nyayiru", "gnayiru", "ஞாயிறு", "ஞாயிற்றுக்கிழமை"] },
  { day: 1, words: ["monday", "mon", "thingal", "thinkal", "திங்கள்", "திங்கட்கிழமை", "திங்கக்கிழமை"] },
  { day: 2, words: ["tuesday", "tue", "tues", "sevvai", "chevvai", "செவ்வாய்", "செவ்வாய்க்கிழமை"] },
  { day: 3, words: ["wednesday", "wed", "budhan", "puthan", "bhudhan", "புதன்", "புதன்கிழமை"] },
  { day: 4, words: ["thursday", "thu", "thur", "thurs", "vyazhan", "viyazhan", "வியாழன்", "வியாழக்கிழமை"] },
  { day: 5, words: ["friday", "fri", "velli", "வெள்ளி", "வெள்ளிக்கிழமை"] },
  { day: 6, words: ["saturday", "sat", "sani", "சனி", "சனிக்கிழமை"] },
];
const MONTHS: { m: number; words: string[] }[] = [
  { m: 1, words: ["january", "jan", "ஜனவரி"] }, { m: 2, words: ["february", "feb", "பிப்ரவரி"] },
  { m: 3, words: ["march", "mar", "மார்ச்"] }, { m: 4, words: ["april", "apr", "ஏப்ரல்"] },
  { m: 5, words: ["may", "மே"] }, { m: 6, words: ["june", "jun", "ஜூன்"] },
  { m: 7, words: ["july", "jul", "ஜூலை"] }, { m: 8, words: ["august", "aug", "ஆகஸ்ட்"] },
  { m: 9, words: ["september", "sep", "sept", "செப்டம்பர்"] }, { m: 10, words: ["october", "oct", "அக்டோபர்"] },
  { m: 11, words: ["november", "nov", "நவம்பர்"] }, { m: 12, words: ["december", "dec", "டிசம்பர்"] },
];

const DAY_AFTER = ["day after tomorrow", "naalanniku", "nalanniku", "naalai marunaal", "நாளை மறுநாள்", "நாளன்னைக்கு", "நாளைக்கு மறுநாள்", "மறுநாள்"];
const TOMORROW = ["tomorrow", "tmrw", "tmw", "tomo", "naalaiku", "nalaiku", "naalaikku", "nalaikku", "naalai", "nalai", "நாளை", "நாளைக்கு"];
const TODAY = ["today", "tonight", "innaiku", "inniki", "innaikku", "indru", "இன்று", "இன்னைக்கு", "இன்றைக்கு", "இன்னிக்கு"];

function resolveDayMonth(today: string, day: number, month: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const year = +today.slice(0, 4);
  for (const y of [year, year + 1]) {
    const iso = `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const check = new Date(`${iso}T00:00:00Z`);
    if (check.getUTCDate() !== day) return null; // 31 Feb etc.
    if (iso >= today) return iso;
  }
  return null;
}

/** Resolves relative and absolute date expressions against the salon-local `today`. */
export function extractDate(text: string, today: string): string | null {
  const t = normalize(text);
  if (containsAny(t, DAY_AFTER)) return addDays(today, 2);
  if (containsAny(t, TOMORROW)) return addDays(today, 1);
  if (containsAny(t, TODAY)) return today;

  // 5/12, 05-12, 5.12 (day/month — Indian order); optional year
  const dm = t.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/);
  if (dm) {
    const r = resolveDayMonth(today, +dm[1], +dm[2]);
    if (r) return r;
  }
  for (const { m, words } of MONTHS) {
    for (const w of words) {
      const wn = normalize(w);
      const esc = wn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const sep = hasTamilScript(wn) ? "\\s*" : "\\s+";
      const re1 = new RegExp(`(\\d{1,2})(?:st|nd|rd|th|ம்)?(?:\\s+of)?${sep}${esc}(?![\\p{L}])`, "u");
      const re2 = new RegExp(`(?<![\\p{L}])${esc}${sep}(\\d{1,2})(?:st|nd|rd|th|ம்)?\\b`, "u");
      const hit = t.match(re1) ?? t.match(re2);
      if (hit) {
        const r = resolveDayMonth(today, +hit[1], m);
        if (r) return r;
      }
    }
  }
  const nextWeek = /\bnext\b|அடுத்த|adutha/.test(t);
  for (const { day, words } of WEEKDAYS) {
    if (containsAny(t, words)) {
      const todayDow = weekdayOf(today);
      let delta = (day - todayDow + 7) % 7;
      if (delta === 0 && nextWeek) delta = 7;
      return addDays(today, delta);
    }
  }
  return null;
}

// ------------------------------------------------------------------ times
const MORNING = ["morning", "am", "a.m", "kaalai", "kalaila", "kaalaila", "காலை", "காலையில்"];
const AFTERNOON = ["afternoon", "noon", "madhiyam", "mathiyam", "மதியம்", "மத்தியானம்"];
const EVENING = ["evening", "pm", "p.m", "saayangalam", "sayangalam", "maalai", "malai", "சாயங்காலம்", "மாலை"];
const NIGHT = ["night", "tonight", "raathiri", "rathiri", "இரவு", "ராத்திரி", "நைட்"];

/**
 * Extracts a wall-clock time as HH:MM (24h). Hours 1-7 with no period are assumed PM
 * because salons are rarely open before 8am; the confirmation step catches mistakes.
 */
export function extractTime(text: string): string | null {
  const t = normalize(text).replace(/(\d)\s*(am|pm|a\.m|p\.m)\b/g, "$1 $2");
  // Times must not be part of a phone number or date.
  const m =
    t.match(/(?<![\d/+-])(\d{1,2})[:.](\d{2})(?![\d/])\s*(am|pm|a\.m|p\.m)?/) ??
    t.match(/(?<![\d/+-])(\d{1,2})\s*(?:மணிக்கு|மணி|mani(?:kku|ku)?|o'?\s?clock|hrs?|hours)/) ??
    t.match(/(?<![\d/+-])(\d{1,2})\s+(am|pm|a\.m|p\.m)\b/);
  if (!m) {
    if (containsAny(t, ["noon", "மதியம் 12", "uchi"])) return "12:00";
    return null;
  }
  let h = +m[1];
  const mins = m[2] && /^\d{2}$/.test(m[2]) ? +m[2] : 0;
  const explicit = (m[3] ?? (m[2] && !/^\d/.test(m[2]) ? m[2] : "")) || "";
  if (h > 23 || mins > 59) return null;
  const isPm = /p/.test(explicit) || containsAny(t, EVENING) || containsAny(t, NIGHT) ||
    (containsAny(t, AFTERNOON) && h < 12 && h !== 11);
  const isAm = /a/.test(explicit) || containsAny(t, MORNING.filter((w) => w !== "am" && w !== "a.m"));
  if (h <= 12) {
    if (isPm && h < 12) h += 12;
    else if (isAm && h === 12) h = 0;
    else if (!isAm && !isPm && h >= 1 && h <= 7) h += 12;
  }
  return `${String(h).padStart(2, "0")}:${String(mins).padStart(2, "0")}`;
}

// ------------------------------------------------------------------ phone & name
/** Indian mobile numbers (with/without +91/0) or any explicit E.164 number. */
export function extractPhone(text: string, defaultCountry = "91"): string | null {
  const compact = text.replace(/[\s()-]/g, "");
  const intl = compact.match(/\+([1-9]\d{7,14})/);
  if (intl) return `+${intl[1]}`;
  const ind = compact.match(/(?:^|\D)(?:0091|91|0)?([6-9]\d{9})(?!\d)/);
  if (ind && defaultCountry === "91") return `+91${ind[1]}`;
  return null;
}

const NAME_PATTERNS: RegExp[] = [
  /\bmy name is\s+([\p{L}][\p{L}\p{M}.' -]{0,40})/iu,
  /\bname\s*(?:is|:)\s*([\p{L}][\p{L}\p{M}.' -]{0,40})/iu,
  /\b(?:i am|i'm|this is)\s+([\p{L}][\p{L}\p{M}.'-]{0,30})/iu,
  /(?:என்\s*(?:பெயர்|பேர்|பேரு)|பெயர்|பேர்)\s*[:-]?\s*([\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+)?)/u,
  /\b(?:en|enoda|ennoda|my)\s+(?:peyar|per|peru|pear)\s*[:-]?\s*([\p{L}][\p{L}.'-]{0,30})/iu,
  /\bnaan\s+([\p{L}][\p{L}.'-]{1,30})/iu,
  /^நான்\s+([\p{L}\p{M}]+)/u,
];
const NAME_STOP = new Set([
  "a", "the", "here", "looking", "interested", "coming", "want", "need", "not", "fine", "ok", "okay", "good",
  "available", "free", "busy", "late", "booking", "calling", "tamil", "english", "from", "at", "in",
  "வருகிறேன்", "வரேன்", "வருவேன்", "தான்",
]);
const NAME_TRAILERS = /\s*(?:தான்|ங்க|da|than|thaan|here|speaking|and.*|மற்றும்.*|,.*)$/iu;

function cleanName(raw: string): string | null {
  let n = raw.replace(/[.,!?।]+$/u, "").replace(NAME_TRAILERS, "").trim();
  n = n.split(/\s+/).slice(0, 3).join(" ");
  // Drop trailing words that clearly aren't names (e.g. "Arun phone 98...").
  n = n.replace(/\s+(phone|mobile|number|no|நம்பர்|போன்|மொபைல்).*$/iu, "").trim();
  if (!n || n.length < 2 || /\d/.test(n)) return null;
  if (NAME_STOP.has(n.toLowerCase().split(" ")[0])) return null;
  return n.split(" ").map((w) => (hasTamilScript(w) ? w : w[0].toUpperCase() + w.slice(1).toLowerCase())).join(" ");
}

export function extractName(text: string, expectingName = false): string | null {
  for (const re of NAME_PATTERNS) {
    const m = text.match(re);
    if (m) {
      const n = cleanName(m[1]);
      if (n) return n;
    }
  }
  if (expectingName) {
    // The assistant just asked for a name: accept a short reply that looks like one.
    const stripped = text.replace(/[+\d\s()-]{8,}/g, " ").trim();
    const words = stripped.split(/\s+/).filter(Boolean);
    if (words.length >= 1 && words.length <= 3 && !/\d/.test(stripped) && !detectIntent(stripped) &&
        !extractDate(stripped, "2000-01-01") && !isYes(stripped) && !isNo(stripped)) {
      return cleanName(stripped);
    }
  }
  return null;
}

// ------------------------------------------------------------------ yes / no / choice
const YES = ["yes", "yeah", "yep", "ya", "yup", "ok", "okay", "sure", "confirm", "correct", "right", "go ahead", "proceed", "fine",
  "seri", "sari", "aama", "aamaa", "haan", "ha", "okay pannunga", "book pannunga", "pannunga",
  "சரி", "ஆமா", "ஆமாம்", "ஆம்", "ஓகே", "ஓகே பண்ணுங்க", "பண்ணுங்க", "உறுதி", "சரியானது"];
const NO = ["no", "nope", "nah", "wrong", "not correct", "incorrect", "change", "illa", "illai", "vendam", "venda", "thappu",
  "இல்லை", "இல்ல", "வேண்டாம்", "வேணாம்", "தவறு", "தப்பு", "மாற்று"];

export function isYes(text: string): boolean {
  const t = normalize(text);
  return t.length <= 40 && containsAny(t, YES) && !containsAny(t, NO);
}
export function isNo(text: string): boolean {
  const t = normalize(text);
  return t.length <= 60 && containsAny(t, NO);
}

export function extractSlotChoice(text: string, offered: number): number | null {
  const t = normalize(text);
  const m = t.match(/^(?:option|slot|no\.?|number|#)?\s*(\d)(?:st|nd|rd|th|வது)?\s*(?:option|slot)?$/);
  if (m && +m[1] >= 1 && +m[1] <= offered) return +m[1];
  const ord: [string[], number][] = [
    [["first", "முதல்", "முதலாவது", "modhal", "first one"], 1],
    [["second", "இரண்டாவது", "ரெண்டாவது", "second one"], 2],
    [["third", "மூன்றாவது", "மூணாவது", "third one"], 3],
  ];
  for (const [words, n] of ord) if (n <= offered && containsAny(t, words)) return n;
  return null;
}

// ------------------------------------------------------------------ combined
export interface RuleContext {
  today: string;
  services: CatalogService[];
  awaiting?: string | null;
  offeredSlots?: number;
}

export function extractWithRules(text: string, ctx: RuleContext): TurnSignal {
  const service = matchService(text, ctx.services);
  const phone = extractPhone(text);
  // Avoid reading digits of a phone number as a time or date.
  const withoutPhone = phone ? text.replace(/[+\d][\d\s()-]{8,}\d/g, " ") : text;
  const sig: TurnSignal = {
    intent: detectIntent(withoutPhone),
    language: detectLanguage(text),
    service_id: service?.id ?? null,
    requested_date: extractDate(withoutPhone, ctx.today),
    requested_time: extractTime(withoutPhone),
    phone,
    customer_name: extractName(withoutPhone, ctx.awaiting === "customer_name"),
    confirmation: isYes(text) ? "yes" : isNo(text) ? "no" : null,
    slot_choice: ctx.offeredSlots ? extractSlotChoice(text, ctx.offeredSlots) : null,
  };
  // A bare service mention ("haircut tomorrow") is a booking intent.
  if (!sig.intent && (sig.service_id || sig.requested_date || sig.requested_time)) sig.intent = "BOOK_APPOINTMENT";
  return sig;
}
