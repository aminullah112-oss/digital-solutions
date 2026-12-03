import { Link } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Bot, CalendarCheck2, CalendarX2, ClipboardCheck, IndianRupee, Users, XCircle, Ban } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { useSummary } from "@/features/analytics/data";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/badge";
import { EmptyState, ErrorState, PageHeader, Skeleton } from "@/components/ui/feedback";
import { fmtMoney, fmtTime, localISODate, zonedToUtc } from "@/lib/format";
import { addDays } from "@shared/datetime.ts";

export function Metric({ label, value, icon: Icon, hint, tone = "text-champagne", to }: { label: string; value: React.ReactNode; icon: React.ComponentType<{ className?: string }>; hint?: string; tone?: string; to?: string }) {
  const body = (
    <Card className="h-full p-5 transition-colors hover:bg-surface-2">
      <div className="flex items-center justify-between"><p className="text-sm text-muted">{label}</p><Icon className={`size-4 ${tone}`} /></div>
      <p className="mt-3 font-display text-3xl">{value}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </Card>
  );
  return to ? <Link to={to}>{body}</Link> : body;
}

export default function OverviewPage() {
  const salon = useCurrentSalon();
  const today = localISODate(salon.timezone);
  const from = zonedToUtc(today, "00:00", salon.timezone);
  const to = zonedToUtc(addDays(today, 1), "00:00", salon.timezone);
  const canSeeStats = salon.can("owner", "manager", "receptionist");
  const s = useSummary(salon.salon_id, from, to);
  const todays = useQuery({
    queryKey: ["appointments-today", salon.salon_id, today],
    queryFn: async () => {
      const { data, error } = await supabase.from("appointments")
        .select("id,starts_at,status,customer:customers(full_name),service:services(name_en),staff:staff(display_name)")
        .eq("salon_id", salon.salon_id).gte("starts_at", from.toISOString()).lt("starts_at", to.toISOString())
        .in("status", ["APPROVED", "COMPLETED", "RESCHEDULE_REQUESTED", "PENDING_APPROVAL"]).order("starts_at");
      if (error) throw error;
      return data as unknown as { id: string; starts_at: string; status: string; customer: { full_name: string | null } | null; service: { name_en: string } | null; staff: { display_name: string } | null }[];
    },
  });
  useRealtimeInvalidate(salon.salon_id, ["appointments", "appointment_requests"], [["analytics"], ["appointments-today"]]);
  const d = s.data;
  const byStatus = d?.appointments_by_status ?? {};

  return (
    <div>
      <PageHeader title={`Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}`} description={`${salon.name} · today`} />
      {canSeeStats && (s.error ? <ErrorState error={s.error} onRetry={() => s.refetch()} /> : (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {!d ? Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-28" />) : <>
            <Metric label="Today's appointments" value={(byStatus.APPROVED ?? 0) + (byStatus.COMPLETED ?? 0) + (byStatus.RESCHEDULE_REQUESTED ?? 0)} icon={CalendarCheck2} to="/app/appointments" />
            <Metric label="Pending approvals" value={d.pending_approvals} icon={ClipboardCheck} tone="text-warning" to="/app/approvals" hint="All dates" />
            <Metric label="Confirmed" value={(byStatus.APPROVED ?? 0)} icon={CalendarCheck2} tone="text-success" />
            <Metric label="Rejected requests" value={byStatus.REJECTED ?? 0} icon={XCircle} tone="text-danger" />
            <Metric label="Cancellations" value={byStatus.CANCELLED ?? 0} icon={Ban} tone="text-muted" />
            <Metric label="Total customers" value={d.total_customers} icon={Users} to="/app/customers" />
            <Metric label="Revenue (actual)" value={fmtMoney(d.revenue_actual)} icon={IndianRupee} hint={`+ ${fmtMoney(d.revenue_estimated)} estimated from confirmed`} />
            <Metric label="AI conversations" value={d.conversations_total} icon={Bot} to="/app/conversations" hint={d.handoff_rate != null ? `${Math.round(d.handoff_rate * 100)}% handed to staff` : undefined} />
          </>}
        </div>
      ))}

      <Card className="mt-8 p-5">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="font-display text-xl">Today's schedule</h2>
          <Link to="/app/appointments" className="flex items-center gap-1 text-sm text-accent">All appointments <ArrowRight className="size-4" /></Link>
        </div>
        {todays.isLoading ? <Skeleton className="h-40" /> : todays.error ? <ErrorState error={todays.error} /> : !todays.data?.length ? (
          <EmptyState icon={CalendarX2} title="No appointments today" />
        ) : (
          <ul className="divide-y divide-border">
            {todays.data.map((a) => (
              <li key={a.id} className="flex items-center gap-4 py-3">
                <span className="w-20 font-medium tabular-nums">{fmtTime(a.starts_at, salon.timezone)}</span>
                <span className="flex-1"><span className="font-medium">{a.customer?.full_name ?? "—"}</span> <span className="text-muted">· {a.service?.name_en}</span></span>
                <span className="hidden text-sm text-muted sm:inline">{a.staff?.display_name ?? "Unassigned"}</span>
                <StatusBadge status={a.status} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
