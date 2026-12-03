import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";

/** Invalidates query keys when rows for this salon change (RLS applies to realtime events). */
export function useRealtimeInvalidate(salonId: string | undefined, tables: string[], keys: unknown[][]) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!salonId) return;
    const ch = supabase.channel(`rt:${salonId}:${tables.join(",")}`);
    for (const table of tables) {
      ch.on("postgres_changes", { event: "*", schema: "public", table, filter: `salon_id=eq.${salonId}` }, () => {
        for (const k of keys) qc.invalidateQueries({ queryKey: k });
      });
    }
    ch.subscribe();
    return () => { supabase.removeChannel(ch); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [salonId, tables.join(","), JSON.stringify(keys)]);
}
