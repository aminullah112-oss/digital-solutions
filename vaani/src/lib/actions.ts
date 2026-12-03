import { functionsUrl, supabase } from "./supabase";

/**
 * Asks the dispatcher to send queued notifications now (it also runs every minute via cron).
 * Failure here is non-fatal: the decision is already committed and the outbox will retry.
 */
export async function kickDispatcher() {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return;
  try {
    await fetch(`${functionsUrl}/notifications-dispatch`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, apikey: import.meta.env.VITE_SUPABASE_ANON_KEY as string },
    });
  } catch { /* cron will pick it up */ }
}

export async function rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw error;
  return data as T;
}
