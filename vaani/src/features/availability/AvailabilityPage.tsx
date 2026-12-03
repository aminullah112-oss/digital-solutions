import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarOff, Plus, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { useStaffList } from "@/features/approvals/ApprovalsPage";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, ListSkeleton, PageHeader } from "@/components/ui/feedback";
import { Field, Input, NativeSelect } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { fmtDateTime, localISODate, zonedToUtc } from "@/lib/format";
import { friendlyError } from "@/lib/utils";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
type Interval = { weekday: number; opens_at: string; closes_at: string };

export default function AvailabilityPage() {
  const salon = useCurrentSalon();
  const canEdit = salon.can("owner", "manager");
  return (
    <div>
      <PageHeader title="Availability" description={`Opening hours, breaks, holidays and staff leave. Times are in ${salon.timezone}.`} />
      <div className="grid gap-6 xl:grid-cols-2">
        <WorkingHours canEdit={canEdit} />
        <div className="flex flex-col gap-6"><Closures canEdit={canEdit} /><TimeOff canEdit={canEdit} /></div>
      </div>
    </div>
  );
}

function WorkingHours({ canEdit }: { canEdit: boolean }) {
  const salon = useCurrentSalon();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ["hours", salon.salon_id],
    queryFn: async () => {
      const { data, error } = await supabase.from("salon_working_hours").select("weekday,opens_at,closes_at").eq("salon_id", salon.salon_id).order("weekday").order("opens_at");
      if (error) throw error;
      return data.map((d) => ({ ...d, opens_at: d.opens_at.slice(0, 5), closes_at: d.closes_at.slice(0, 5) })) as Interval[];
    },
  });
  const [rows, setRows] = React.useState<Interval[] | null>(null);
  React.useEffect(() => { if (q.data) setRows(q.data); }, [q.data]);
  const save = useMutation({
    mutationFn: async (next: Interval[]) => {
      for (const r of next) if (r.closes_at <= r.opens_at) throw new Error(`${DAYS[r.weekday]}: closing time must be after opening time`);
      // Replace the full set: delete then insert. If insert fails, restore the previous rows.
      const prev = q.data ?? [];
      const del = await supabase.from("salon_working_hours").delete().eq("salon_id", salon.salon_id);
      if (del.error) throw del.error;
      const ins = await supabase.from("salon_working_hours").insert(next.map((r) => ({ ...r, salon_id: salon.salon_id })));
      if (ins.error) {
        await supabase.from("salon_working_hours").insert(prev.map((r) => ({ ...r, salon_id: salon.salon_id })));
        throw ins.error;
      }
    },
    onSuccess: () => { toast("success", "Opening hours saved"); qc.invalidateQueries({ queryKey: ["hours"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  if (q.isLoading || !rows) return <ListSkeleton />;
  if (q.error) return <ErrorState error={q.error} />;
  const update = (i: number, patch: Partial<Interval>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Card>
      <CardHeader><CardTitle>Opening hours</CardTitle><CardDescription>Add a second interval on a day to model a lunch break.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-4">
        {DAYS.map((day, d) => {
          const items = rows.map((r, i) => ({ r, i })).filter((x) => x.r.weekday === d);
          return (
            <div key={d} className="flex flex-wrap items-start gap-3 border-b border-border pb-3">
              <span className="w-24 pt-2 text-sm font-medium">{day}</span>
              <div className="flex flex-1 flex-col gap-2">
                {items.length === 0 && <span className="pt-2 text-sm text-muted">Closed</span>}
                {items.map(({ r, i }) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input type="time" className="w-32" value={r.opens_at} disabled={!canEdit} onChange={(e) => update(i, { opens_at: e.target.value })} aria-label={`${day} opens`} />
                    <span className="text-muted">–</span>
                    <Input type="time" className="w-32" value={r.closes_at} disabled={!canEdit} onChange={(e) => update(i, { closes_at: e.target.value })} aria-label={`${day} closes`} />
                    {canEdit && <Button size="icon" variant="ghost" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove interval"><Trash2 /></Button>}
                  </div>
                ))}
              </div>
              {canEdit && <Button size="sm" variant="ghost" onClick={() => setRows([...rows, { weekday: d, opens_at: items.length ? "14:00" : "09:00", closes_at: items.length ? "20:00" : "13:00" }])}><Plus />Add</Button>}
            </div>
          );
        })}
        {canEdit && <Button className="self-end" onClick={() => save.mutate(rows)} loading={save.isPending}>Save hours</Button>}
      </CardContent>
    </Card>
  );
}

function Closures({ canEdit }: { canEdit: boolean }) {
  const salon = useCurrentSalon();
  const qc = useQueryClient();
  const toast = useToast();
  const [date, setDate] = React.useState("");
  const [reason, setReason] = React.useState("");
  const q = useQuery({
    queryKey: ["closures", salon.salon_id],
    queryFn: async () => {
      const { data, error } = await supabase.from("salon_closures").select("*").eq("salon_id", salon.salon_id).gte("closed_on", localISODate(salon.timezone)).order("closed_on");
      if (error) throw error;
      return data;
    },
  });
  const add = useMutation({
    mutationFn: async () => { const { error } = await supabase.from("salon_closures").insert({ salon_id: salon.salon_id, closed_on: date, reason: reason || null }); if (error) throw error; },
    onSuccess: () => { setDate(""); setReason(""); qc.invalidateQueries({ queryKey: ["closures"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  const del = useMutation({
    mutationFn: async (id: string) => { const { error } = await supabase.from("salon_closures").delete().eq("id", id); if (error) throw error; },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["closures"] }),
  });
  return (
    <Card>
      <CardHeader><CardTitle>Holidays & closures</CardTitle><CardDescription>No bookings are offered on these days.</CardDescription></CardHeader>
      <CardContent>
        {canEdit && (
          <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (date) add.mutate(); }}>
            <Field label="Date"><Input type="date" value={date} min={localISODate(salon.timezone)} onChange={(e) => setDate(e.target.value)} /></Field>
            <div className="flex-1"><Field label="Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Pongal" /></Field></div>
            <Button type="submit" loading={add.isPending}><CalendarOff />Add</Button>
          </form>
        )}
        <ul className="divide-y divide-border text-sm">
          {q.data?.length ? q.data.map((c) => (
            <li key={c.id} className="flex items-center justify-between py-2"><span>{c.closed_on} {c.reason && <span className="text-muted">· {c.reason}</span>}</span>{canEdit && <Button size="sm" variant="ghost" onClick={() => del.mutate(c.id)}>Remove</Button>}</li>
          )) : <li className="py-2 text-muted">No upcoming closures.</li>}
        </ul>
      </CardContent>
    </Card>
  );
}

function TimeOff({ canEdit }: { canEdit: boolean }) {
  const salon = useCurrentSalon();
  const staff = useStaffList(salon.salon_id);
  const qc = useQueryClient();
  const toast = useToast();
  const [v, setV] = React.useState({ staff_id: "", date: "", from: "09:00", to: "20:00" });
  const q = useQuery({
    queryKey: ["timeoff", salon.salon_id],
    queryFn: async () => {
      const { data, error } = await supabase.from("staff_time_off").select("id,starts_at,ends_at,reason,staff:staff(display_name)").eq("salon_id", salon.salon_id).gte("ends_at", new Date().toISOString()).order("starts_at");
      if (error) throw error;
      return data as unknown as { id: string; starts_at: string; ends_at: string; reason: string | null; staff: { display_name: string } | null }[];
    },
  });
  const add = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("staff_time_off").insert({
        salon_id: salon.salon_id, staff_id: v.staff_id,
        starts_at: zonedToUtc(v.date, v.from, salon.timezone).toISOString(), ends_at: zonedToUtc(v.date, v.to, salon.timezone).toISOString(),
      });
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["timeoff"] }),
    onError: (e) => toast("error", friendlyError(e)),
  });
  const del = useMutation({
    mutationFn: async (id: string) => { const { error } = await supabase.from("staff_time_off").delete().eq("id", id); if (error) throw error; },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["timeoff"] }),
  });
  return (
    <Card>
      <CardHeader><CardTitle>Staff leave</CardTitle><CardDescription>A stylist on leave isn't offered for bookings.</CardDescription></CardHeader>
      <CardContent>
        {canEdit && (
          <form className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-5 sm:items-end" onSubmit={(e) => { e.preventDefault(); if (v.staff_id && v.date && v.to > v.from) add.mutate(); }}>
            <NativeSelect className="col-span-2 sm:col-span-1" value={v.staff_id} onChange={(e) => setV({ ...v, staff_id: e.target.value })} aria-label="Stylist"><option value="">Stylist…</option>{staff.data?.map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}</NativeSelect>
            <Input type="date" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} aria-label="Date" />
            <Input type="time" value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} aria-label="From" />
            <Input type="time" value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} aria-label="To" />
            <Button type="submit" loading={add.isPending}>Add</Button>
          </form>
        )}
        <ul className="divide-y divide-border text-sm">
          {q.data?.length ? q.data.map((t) => (
            <li key={t.id} className="flex items-center justify-between py-2"><span>{t.staff?.display_name} · {fmtDateTime(t.starts_at, salon.timezone)} → {fmtDateTime(t.ends_at, salon.timezone)}</span>{canEdit && <Button size="sm" variant="ghost" onClick={() => del.mutate(t.id)}>Remove</Button>}</li>
          )) : <li className="py-2 text-muted">No upcoming leave.</li>}
        </ul>
      </CardContent>
    </Card>
  );
}
