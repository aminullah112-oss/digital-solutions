import type { Lang } from "./schemas.ts";

/**
 * Turns a chat reply into text a TTS engine reads correctly.
 *
 * Tamil voices read "10:30 AM", "₹1,250" and "27" as English or digit by digit, which sounds
 * foreign mid-sentence. This spells times, money and numbers out in Tamil words, and strips
 * markdown and emoji that engines either read aloud or choke on. It never changes the text the
 * customer sees; only the audio input.
 */
export function normaliseForSpeech(text: string, lang: Lang): string {
  let s = stripFormatting(text);
  if (lang === "ta") {
    s = s.replace(TIME_RE, (_m, h, m, ap) => tamilTime(+h, m ? +m : 0, ap));
    s = s.replace(MONEY_RE, (_m, n) => `${tamilNumber(toInt(n))} ரூபாய்`);
    s = s.replace(/\d{6,}/g, (d) => [...d].map((c) => TA_ONES[+c]).join(" ")); // phone numbers, ids
    s = s.replace(new RegExp(NUM, "g"), (n) => tamilNumber(toInt(n)));
  } else {
    s = s.replace(MONEY_RE, (_m, n) => `${toInt(n)} rupees`);
  }
  return s.replace(/[ \t]{2,}/g, " ").trim();
}

// "10:30 AM", "7 pm", "9.a.m." — the sentence's own full stop is left alone.
const TIME_RE = /\b(\d{1,2})(?::(\d{2}))?\s*([AaPp])(?:\.\s?[Mm]\.|\s?[Mm](?![A-Za-z]))/g;
const NUM = String.raw`\d+(?:,\d{2,3})*`; // Indian or Western grouping; never eats a trailing comma
const MONEY_RE = new RegExp(String.raw`(?:₹|\bRs\.?|\bINR|ரூ\.?)\s*(${NUM})(?:\.\d+)?`, "gi");

function toInt(n: string) { return parseInt(n.replace(/,/g, ""), 10); }

function stripFormatting(t: string) {
  return t
    .replace(/[*_`#>~]+/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
    .replace(/\s*[•·]\s*/g, ", ");
}

/** "10:30 AM" -> "காலை பத்து மணி முப்பது நிமிடம்". Period word follows everyday Chennai usage. */
export function tamilTime(h12: number, min: number, ampm: string): string {
  const pm = ampm.toLowerCase() === "p";
  const h24 = (h12 % 12) + (pm ? 12 : 0);
  const period = h24 < 5 ? "அதிகாலை" : h24 < 12 ? "காலை" : h24 < 16 ? "மதியம்" : h24 < 19 ? "மாலை" : "இரவு";
  const hour = tamilNumber(h12 % 12 === 0 ? 12 : h12 % 12);
  if (min === 0) return `${period} ${hour} மணி`;
  if (min === 30) return `${period} ${TA_HALF_PAST[h12 % 12]} மணி`; // "பத்தரை மணி", as a receptionist says it
  return `${period} ${hour} மணி ${tamilNumber(min)} நிமிடம்`;
}

// "half past" forms, indexed by hour % 12 (0 = 12).
const TA_HALF_PAST = ["பன்னிரண்டரை", "ஒன்றரை", "இரண்டரை", "மூன்றரை", "நான்கரை", "ஐந்தரை", "ஆறரை", "ஏழரை", "எட்டரை", "ஒன்பதரை", "பத்தரை", "பதினொன்றரை"];
const TA_ONES = ["பூஜ்ஜியம்", "ஒன்று", "இரண்டு", "மூன்று", "நான்கு", "ஐந்து", "ஆறு", "ஏழு", "எட்டு", "ஒன்பது"];
const TA_TEENS = ["பத்து", "பதினொன்று", "பன்னிரண்டு", "பதின்மூன்று", "பதினான்கு", "பதினைந்து", "பதினாறு", "பதினேழு", "பதினெட்டு", "பத்தொன்பது"];
const TA_TENS = ["", "", "இருபது", "முப்பது", "நாற்பது", "ஐம்பது", "அறுபது", "எழுபது", "எண்பது", "தொண்ணூறு"];
const TA_TENS_JOIN = ["", "", "இருபத்தி", "முப்பத்தி", "நாற்பத்தி", "ஐம்பத்தி", "அறுபத்தி", "எழுபத்தி", "எண்பத்தி", "தொண்ணூற்றி"];
const TA_HUNDREDS = ["", "நூறு", "இருநூறு", "முந்நூறு", "நானூறு", "ஐநூறு", "அறுநூறு", "எழுநூறு", "எண்ணூறு", "தொள்ளாயிரம்"];
const TA_HUNDREDS_JOIN = ["", "நூற்றி", "இருநூற்றி", "முந்நூற்றி", "நானூற்றி", "ஐநூற்றி", "அறுநூற்றி", "எழுநூற்றி", "எண்ணூற்றி", "தொள்ளாயிரத்து"];
const TA_THOUSANDS = ["", "ஆயிரம்", "இரண்டாயிரம்", "மூவாயிரம்", "நான்காயிரம்", "ஐந்தாயிரம்", "ஆறாயிரம்", "ஏழாயிரம்", "எட்டாயிரம்", "ஒன்பதாயிரம்", "பத்தாயிரம்"];

function below100(n: number): string {
  if (n < 10) return TA_ONES[n];
  if (n < 20) return TA_TEENS[n - 10];
  const t = Math.floor(n / 10), o = n % 10;
  return o === 0 ? TA_TENS[t] : `${TA_TENS_JOIN[t]} ${TA_ONES[o]}`;
}

function below1000(n: number): string {
  const h = Math.floor(n / 100), r = n % 100;
  if (h === 0) return below100(r);
  return r === 0 ? TA_HUNDREDS[h] : `${TA_HUNDREDS_JOIN[h]} ${below100(r)}`;
}

/** Joining form: the "and" vowel a Tamil number takes when more follows ("ஆயிரம்" -> "ஆயிரத்து"). */
function joining(word: string): string {
  return /(?:யிரம்|லட்சம்)$/.test(word) ? word.replace(/ம்$/, "த்து") : word;
}

function thousandsWord(k: number): string {
  if (k <= 10) return TA_THOUSANDS[k];
  return `${below1000(k)} ஆயிரம்`;
}

/** Whole numbers 0..99,99,99,999 in spoken Tamil; larger values fall back to digits. */
export function tamilNumber(n: number): string {
  if (!Number.isFinite(n) || n < 0 || n > 999_999_999) return String(n);
  if (n < 1000) return below1000(n);
  const parts: string[] = [];
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor((n % 10_000_000) / 100_000);
  const thousand = Math.floor((n % 100_000) / 1000);
  const rest = n % 1000;
  if (crore) parts.push(`${crore === 1 ? "ஒரு" : below1000(crore)} கோடி`);
  if (lakh) parts.push(`${lakh === 1 ? "ஒரு" : below100(lakh)} லட்சம்`);
  if (thousand) parts.push(thousandsWord(thousand));
  if (rest) parts.push(below1000(rest));
  return parts.map((p, i) => (i < parts.length - 1 ? joining(p) : p)).join(" ");
}
