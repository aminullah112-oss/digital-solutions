import * as React from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { BarChart3, Bell, CalendarDays, ClipboardCheck, Clock, LayoutDashboard, LogOut, Menu, MessagesSquare, Moon, Scissors, Settings, Sun, Users, UserSquare2, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useSalon } from "@/features/auth/salon-context";
import { useTheme } from "@/hooks/use-theme";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { cn } from "@/lib/utils";
import type { Role } from "@/types/db";
import { Button } from "@/components/ui/button";

const NAV: { to: string; label: string; icon: React.ComponentType<{ className?: string }>; roles?: Role[] }[] = [
  { to: "/app", label: "Overview", icon: LayoutDashboard },
  { to: "/app/approvals", label: "Pending approvals", icon: ClipboardCheck, roles: ["owner", "manager", "receptionist"] },
  { to: "/app/appointments", label: "Appointments", icon: CalendarDays },
  { to: "/app/conversations", label: "Live conversations", icon: MessagesSquare, roles: ["owner", "manager", "receptionist"] },
  { to: "/app/customers", label: "Customers", icon: Users },
  { to: "/app/services", label: "Services", icon: Scissors },
  { to: "/app/staff", label: "Staff", icon: UserSquare2 },
  { to: "/app/availability", label: "Availability", icon: Clock },
  { to: "/app/notifications", label: "Notifications", icon: Bell, roles: ["owner", "manager", "receptionist"] },
  { to: "/app/analytics", label: "Analytics", icon: BarChart3, roles: ["owner", "manager", "receptionist"] },
  { to: "/app/settings", label: "Settings", icon: Settings, roles: ["owner", "manager"] },
];

export function AppShell() {
  const { current, salons, setCurrent, can } = useSalon();
  const { theme, toggle } = useTheme();
  const [open, setOpen] = React.useState(false);
  const navigate = useNavigate();
  const pending = useQuery({
    queryKey: ["pending-count", current?.salon_id],
    enabled: Boolean(current) && can("owner", "manager", "receptionist"),
    queryFn: async () => {
      const { count, error } = await supabase.from("appointment_requests").select("id", { count: "exact", head: true })
        .eq("salon_id", current!.salon_id).in("status", ["PENDING_APPROVAL", "NEEDS_INFO"]);
      if (error) throw error;
      return count ?? 0;
    },
  });
  const handoffs = useQuery({
    queryKey: ["handoff-count", current?.salon_id],
    enabled: Boolean(current) && can("owner", "manager", "receptionist"),
    queryFn: async () => {
      const { count, error } = await supabase.from("conversations").select("id", { count: "exact", head: true })
        .eq("salon_id", current!.salon_id).eq("mode", "HUMAN").is("closed_at", null);
      if (error) throw error;
      return count ?? 0;
    },
  });
  useRealtimeInvalidate(current?.salon_id, ["appointment_requests", "conversations"], [["pending-count"], ["handoff-count"]]);

  const nav = NAV.filter((n) => !n.roles || can(...n.roles));
  const badge = (to: string) => (to === "/app/approvals" ? pending.data : to === "/app/conversations" ? handoffs.data : 0);

  const sidebar = (
    <nav className="flex h-full flex-col gap-1 p-4" aria-label="Main">
      <div className="mb-6 px-2">
        <p className="font-display text-2xl text-champagne">Vaani</p>
        {salons.length > 1 ? (
          <select className="mt-2 w-full rounded-lg border border-border bg-surface-2 p-1.5 text-sm" value={current?.salon_id} onChange={(e) => setCurrent(e.target.value)} aria-label="Salon">
            {salons.map((s) => <option key={s.salon_id} value={s.salon_id}>{s.name}</option>)}
          </select>
        ) : <p className="mt-1 truncate text-sm text-muted">{current?.name}</p>}
        <p className="mt-1 text-xs capitalize text-muted">{current?.role}</p>
      </div>
      {nav.map((n) => (
        <NavLink key={n.to} to={n.to} end={n.to === "/app"} onClick={() => setOpen(false)}
          className={({ isActive }) => cn("flex items-center gap-3 rounded-xl px-3 py-2 text-sm transition-colors", isActive ? "bg-accent/15 text-accent" : "text-muted hover:bg-surface-2 hover:text-fg")}>
          <n.icon className="size-4" />
          <span className="flex-1">{n.label}</span>
          {!!badge(n.to) && <span className="rounded-full bg-warning px-2 text-xs font-semibold text-[#2a1d00]">{badge(n.to)}</span>}
        </NavLink>
      ))}
      <div className="mt-auto flex gap-2 pt-4">
        <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle theme">{theme === "dark" ? <Sun /> : <Moon />}</Button>
        <Button variant="ghost" className="flex-1 justify-start" onClick={async () => { await supabase.auth.signOut(); navigate("/login"); }}><LogOut />Sign out</Button>
      </div>
    </nav>
  );

  return (
    <div className="flex h-full">
      <aside className="hidden w-64 shrink-0 border-r border-border bg-surface lg:block">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/60" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 bg-surface">{sidebar}</aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-3 border-b border-border px-4 py-3 lg:hidden">
          <Button variant="ghost" size="icon" onClick={() => setOpen((o) => !o)} aria-label="Menu">{open ? <X /> : <Menu />}</Button>
          <span className="font-display text-lg text-champagne">Vaani</span>
          <span className="truncate text-sm text-muted">{current?.name}</span>
        </header>
        <main className="flex-1 overflow-y-auto p-4 sm:p-6 lg:p-8"><Outlet /></main>
      </div>
    </div>
  );
}

