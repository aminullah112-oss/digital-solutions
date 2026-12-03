import type { Lang } from "./schemas.ts";

const TAMIL_RE = /[஀-௿]/;
const TAMIL_CHARS = /[஀-௿]/g;

// Common Tanglish (Tamil in Latin script) tokens. Matched as whole words.
const TANGLISH_WORDS = [
  "naalaiku", "nalaiku", "naalaikku", "nalaikku", "naalai", "innaiku", "inniki", "innaikku", "pannanum", "pannunga",
  "venum", "vendum", "vendam", "varanum", "irukka", "iruka", "irukku", "evlo", "evvalavu", "enna", "eppo", "epdi",
  "mani", "saayangalam", "sayangalam", "kaalai", "kalaila", "madhiyam", "maalai", "raathiri", "seri", "sari", "aama",
  "illa", "illai", "peyar", "naan", "unga", "vanakkam", "nandri", "mudi", "vettu", "thaadi", "kitta",
  "pesanum", "maathanum", "mathanum", "cancel pannunga", "confirm aacha", "aacha", "aachu", "vaanga", "ponga",
];
const TANGLISH_RE = new RegExp(`\\b(${TANGLISH_WORDS.join("|")})\\b`, "gi");

export function hasTamilScript(text: string): boolean {
  return TAMIL_RE.test(text);
}

/**
 * Detects the customer's language. Tamil script is decisive; Tanglish is Tamil written in Latin
 * script and is detected from common words. Returns null when there is no reliable signal
 * (e.g. "ok", "5pm", a phone number), so the caller keeps the current language.
 */
export function detectLanguage(text: string): Lang | null {
  const t = text.trim();
  if (!t) return null;
  const tamil = (t.match(TAMIL_CHARS) ?? []).length;
  const letters = (t.match(/\p{L}/gu) ?? []).length;
  if (tamil > 0 && tamil >= letters * 0.3) return "ta";
  const tanglishHits = (t.match(TANGLISH_RE) ?? []).length;
  const words = t.split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w)).length;
  if (tanglishHits >= 2 || (tanglishHits === 1 && words <= 3)) return "ta";
  if (words >= 2 && tamil === 0) return "en";
  return null;
}

export function isTanglish(text: string): boolean {
  return !hasTamilScript(text) && detectLanguage(text) === "ta";
}

/** Lowercase, collapse whitespace, strip punctuation (keeps Tamil combining marks). */
export function normalize(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}+:\s/.-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function containsAny(haystack: string, needles: readonly string[]): boolean {
  return needles.some((n) => matchesPhrase(haystack, n));
}

/** Phrase match: Latin phrases must sit on word boundaries; Tamil phrases match as substrings. */
export function matchesPhrase(haystack: string, phrase: string): boolean {
  const p = normalize(phrase);
  if (!p) return false;
  if (hasTamilScript(p)) return haystack.includes(p);
  const escaped = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\p{L}])${escaped}($|[^\\p{L}])`, "u").test(haystack);
}
