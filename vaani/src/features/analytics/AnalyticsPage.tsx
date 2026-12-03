import * as React from "react";
import { BarChart3, CalendarCheck, IndianRupee, MessagesSquare } from "lucide-react";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { useSummary } from "./data";
import { Metric } from "@/features/overview/OverviewPage";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, ListSkeleton, PageHeader } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { CHANNEL_LABEL, LANG_LABEL, addDaysISO, fmtMoney, localISODate, zonedToUtc } from "@/lib/format";
import { cn } from "@/lib/utils";

type Preset = "today" | "7d" | "30d" | "custom";
const pct = (v: number | null) => (v == null ? "—" : `${Math.round(v * 100)}%`);

export default function AnalyticsPage() {
  const salon = useCurrentSalon();
  const today = localISODate(salon.timezone);
  const [preset, setPreset] = React.useState<Preset>("30d");
  const [custom, setCustom] = React.useState({ from: addDaysISO(today, -29), to: today });
  const range = preset === "today" ? { from: today, to: today }
    : preset === "7d" ? { from: addDaysISO(today, -6), to: today }
    : preset === "30d" ? { from: addDaysISO(today, -29), to: today } : custom;
  const valid = range.from <= range.to;
  // [from 00:00, day after "to" 00:00) in salon time
  const from = zonedToUtc(range.from, "00:00", salon.timezone);
  const to = zonedToUtc(addDaysISO(range.to, 1), "00:00", salon.timezone);
  const q = useSummary(salon.salon_id, from, to);
  const d = q.data;
  return (
    <div>
      <PageHeader title="Analytics" description="Actual revenue counts only completed appointments with a final price. Estimated revenue is approved, upcoming work at quoted prices." />
      <div className="mb-6 flex flex-wrap items-end gap-2" role="group" aria-label="Date range">
        {(["today", "7d", "30d", "custom"] as Preset[]).map((p) => (
          <Button key={p} size="sm" variant={preset === p ? "default" : "outline"} onClick={() => setPreset(p)}>
            {p === "today" ? "Today" : p === "7d" ? "Last 7 days" : p === "30d" ? "Last 30 days" : "Custom"}
          </Button>
        ))}
        {preset === "custom" && (
          <>
            <Input type="date" className="w-40" value={custom.from} max={custom.to} onChange={(e) => setCustom({ ...custom, from: e.target.value })} aria-label="From" />
            <Input type="date" className="w-40" value={custom.to} min={custom.from} onChange={(e) => setCustom({ ...custom, to: e.target.value })} aria-label="To" />
          </>
        )}
      </div>
      {!valid ? <p className="text-danger">The start date must be before the end date.</p> : q.isLoading ? <ListSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : d && (
        <div className="flex flex-col gap-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Actual revenue" value={fmtMoney(d.revenue_actual)} icon={IndianRupee} hint="Completed, final price" />
            <Metric label="Estimated revenue" value={fmtMoney(d.revenue_estimated)} icon={IndianRupee} tone="text-accent" hint="Approved, not yet completed" />
            <Metric label="Appointments" value={d.appointments_total} icon={CalendarCheck} hint={`${d.pending_approvals} awaiting approval now`} />
            <Metric label="Conversations" value={d.conversations_total} icon={MessagesSquare} hint={`Hand-off rate ${pct(d.handoff_rate)}`} />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <Metric label="Approval rate" value={pct(d.approval_rate)} icon={BarChart3} />
            <Metric label="Rejection rate" value={pct(d.rejection_rate)} icon={BarChart3} />
            <Metric label="Cancellation rate" value={pct(d.cancellation_rate)} icon={BarChart3} />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader><CardTitle>Daily bookings & revenue</CardTitle></CardHeader>
              <CardContent><DailyBars daily={d.daily} /></CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Popular services</CardTitle></CardHeader>
              <CardContent>
                {d.popular_services.length ? <Bars items={d.popular_services.map((s) => ({ label: s.name_en, value: s.count }))} /> : <p className="text-sm text-muted">No bookings in this range.</p>}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Customers</CardTitle></CardHeader>
              <CardContent className="grid grid-cols-3 gap-4 text-center">
                <Stat label="New" value={d.new_customers} /><Stat label="Repeat" value={d.repeat_customers} /><Stat label="Total" value={d.total_customers} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle>Where requests come from</CardTitle></CardHeader>
              <CardContent className="flex flex-col gap-4">
                <Bars items={Object.entries(d.leads_by_channel).map(([k, v]) => ({ label: CHANNEL_LABEL[k] ?? k, value: v }))} />
                <div className="border-t border-border pt-3"><p className="mb-2 text-sm text-muted">Conversation language</p>
                  <Bars items={Object.entries(d.conversations_by_language).map(([k, v]) => ({ label: LANG_LABEL[k] ?? (k === "unknown" ? "Not detected" : k), value: v }))} />
                </div>
              </CardContent>
            </Card>
          </div>
          <Card>
            <CardHeader><CardTitle>Appointments by status</CardTitle></CardHeader>
            <CardContent><Bars items={Object.entries(d.appointments_by_status).map(([k, v]) => ({ label: k.replaceAll("_", " ").toLowerCase(), value: v }))} /></CardContent>
          </Card>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return <div><p className="text-3xl font-semibold">{value}</p><p className="text-sm text-muted">{label}</p></div>;
}

function Bars({ items }: { items: { label: string; value: number }[] }) {
  if (!items.length) return <p className="text-sm text-muted">No data in this range.</p>;
  const max = Math.max(...items.map((i) => i.value), 1);
  return (
    <ul className="flex flex-col gap-2">
      {items.map((i) => (
        <li key={i.label} className="grid grid-cols-[8rem_1fr_3rem] items-center gap-3 text-sm">
          <span className="truncate capitalize" title={i.label}>{i.label}</span>
          <span className="h-2.5 rounded-full bg-surface-2"><span className="block h-full rounded-full bg-accent" style={{ width: `${(i.value / max) * 100}%` }} /></span>
          <span className="text-right tabular-nums">{i.value}</span>
        </li>
      ))}
    </ul>
  );
}

function DailyBars({ daily }: { daily: { day: string; booked: number; revenue_actual: number }[] }) {
  if (!daily.length) return <p className="text-sm text-muted">No activity in this range.</p>;
  const max = Math.max(...daily.map((d) => d.booked), 1);
  return (
    <div>
      <div className="flex h-40 items-end gap-1" role="img" aria-label="Bookings per day">
        {daily.map((d) => (
          <div key={d.day} className="group relative flex-1">
            <div className={cn("w-full rounded-t bg-accent/80 transition-colors group-hover:bg-champagne")} style={{ height: `${Math.max(4, (d.booked / max) * 160)}px` }} />
            <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 whitespace-nowrap rounded bg-surface-2 px-2 py-1 text-xs shadow group-hover:block">
              {d.day}: {d.booked} booked · {fmtMoney(d.revenue_actual)}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2 flex justify-between text-xs text-muted"><span>{daily[0].day}</span><span>{daily[daily.length - 1].day}</span></div>
    </div>
  );
}
