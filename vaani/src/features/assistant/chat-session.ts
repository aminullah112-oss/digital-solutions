import type { Lang } from "@/types/db";

/**
 * Remembers the open chat per salon so a reload, or a phone that drops the tab, picks the
 * conversation back up. Only the conversation token is kept (it unlocks this one chat and nothing
 * else); messages are fetched again from the server. The server refuses tokens idle for 24h, and
 * this copy is dropped after the same time so a shared device doesn't keep it.
 */
export interface SavedChat { token: string; lang: Lang; savedAt: number }
export const CHAT_TTL_MS = 24 * 3_600_000;
const key = (slug: string) => `salon-chat:${slug}`;

export function loadChat(slug: string, now = Date.now()): SavedChat | null {
  try {
    const raw = localStorage.getItem(key(slug));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<SavedChat>;
    if (typeof v.token !== "string" || v.token.length < 20 || (v.lang !== "ta" && v.lang !== "en") || typeof v.savedAt !== "number"
      || now - v.savedAt > CHAT_TTL_MS) {
      localStorage.removeItem(key(slug));
      return null;
    }
    return v as SavedChat;
  } catch {
    return null; // storage blocked (private mode) or corrupt: start fresh
  }
}

export function saveChat(slug: string, token: string, lang: Lang, now = Date.now()) {
  try { localStorage.setItem(key(slug), JSON.stringify({ token, lang, savedAt: now } satisfies SavedChat)); } catch { /* storage blocked */ }
}

export function clearChat(slug: string) {
  try { localStorage.removeItem(key(slug)); } catch { /* storage blocked */ }
}
