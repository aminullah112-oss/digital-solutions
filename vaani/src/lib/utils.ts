import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Maps database/RPC error codes to staff-friendly messages. */
export function friendlyError(e: unknown): string {
  const msg = String((e as { message?: string })?.message ?? e ?? "");
  const map: [RegExp, string][] = [
    [/SLOT_CONFLICT/, "That stylist already has an approved appointment at this time. Pick another stylist or suggest a different time."],
    [/REQUEST_NOT_PENDING/, "This request was already handled by someone else. The list has been refreshed."],
    [/NO_STAFF_AVAILABLE/, "No stylist is free for this slot. Assign one manually or suggest another time."],
    [/SLOT_UNAVAILABLE/, "That time isn't available."],
    [/FORBIDDEN|permission denied|42501/, "You don't have permission to do this."],
    [/USER_NOT_FOUND/, "No account with that email. Ask them to sign up first, then add them."],
    [/INVALID_INVITE/, "This onboarding code is invalid, expired or already used."],
    [/LAST_OWNER/, "A salon must keep at least one owner."],
    [/duplicate key|unique/i, "That already exists."],
    [/Failed to fetch|NetworkError/i, "Network problem. Check your connection and try again."],
  ];
  for (const [re, text] of map) if (re.test(msg)) return text;
  return msg || "Something went wrong.";
}
