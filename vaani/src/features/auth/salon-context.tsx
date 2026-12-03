import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import type { MySalon, Role } from "@/types/db";
import { useAuth } from "./auth";

interface SalonCtx { salons: MySalon[]; current: MySalon | null; setCurrent: (id: string) => void; loading: boolean; error: unknown; can: (...roles: Role[]) => boolean }
const Ctx = React.createContext<SalonCtx | null>(null);
const KEY = "vaani.salon";

export function SalonProvider({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const q = useQuery({
    queryKey: ["my_salons", session?.user.id],
    enabled: Boolean(session),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("my_salons");
      if (error) throw error;
      return (data ?? []) as MySalon[];
    },
  });
  const [selected, setSelected] = React.useState<string | null>(() => localStorage.getItem(KEY));
  const salons = q.data ?? [];
  const current = salons.find((s) => s.salon_id === selected) ?? salons[0] ?? null;
  const value: SalonCtx = {
    salons, current, loading: q.isLoading, error: q.error,
    setCurrent: (id) => { localStorage.setItem(KEY, id); setSelected(id); },
    // UI convenience only. Every permission is enforced again by RLS / RPC checks.
    can: (...roles) => Boolean(current && roles.includes(current.role)),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSalon() {
  const c = React.useContext(Ctx);
  if (!c) throw new Error("useSalon outside SalonProvider");
  return c;
}
/** For pages under /app where a salon is guaranteed. */
export function useCurrentSalon(): MySalon & { can: SalonCtx["can"] } {
  const c = useSalon();
  if (!c.current) throw new Error("No salon selected");
  return { ...c.current, can: c.can };
}
