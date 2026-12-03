import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { CalendarPlus, ChevronLeft, ChevronRight, CalendarX2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { useStaffList } from "@/features/approvals/ApprovalsPage";
import { useServices } from "@/features/services/ServicesPage";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/badge";
import { ConfirmDialog, Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from "@/components/ui/feedback";
import { Field, Input, NativeSelect } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { CHANNEL_LABEL, fmtMoney, fmtTime, localISODate, zonedToUtc } from "@/lib/format";
import { addDays, formatDate } from "@shared/datetime.ts";
import { friendlyError } from "@/lib/utils";
import { kickDispatcher, rpc } from "@/lib/actions";

interface Row { id: string; starts_at: string; ends_at: string; status: string; channel: string; price_quoted: number; price_final: number | null; staff_id: string | null;
  customer: { full_name: string | null; phone_e164: string | null } | null; service: { name_en: string } | null; staff: { display_name: string } | null }

const STATUSES = ["ALL", "APPROVED", "PENDING_APPROVAL", "RESCHEDULE_REQUESTED", "COMPLETED", "CANCELLED", "REJECTED", "NO_SHOW"];

export default function AppointmentsPage() {
  const salon = useCurrentSalon();
  const [day, setDay] = React.useState(localISODate(salon.timezone));
  const [status, setStatus] = React.useState("ALL");
  const [newOpen, setNewOpen] = React.useState(false);
  const from = zonedToUtc(day, "00:00", salon.timezone).toISOString();
  const to = zonedToUtc(addDays(day, 1), "00:00", salon.timezone).toISOString();
  const q = useQuery({
    queryKey: ["appointments", salon.salon_id, day, status],
    queryFn: async () => {
      let query = supabase.from("appointments")
        .select("id,starts_at,ends_at,status,channel,price_quoted,price_final,staff_id,customer:customers(full_name,phone_e164),service:services(name_en),staff:staff(display_name)")
        .eq("salon_id", salon.salon_id).gte("starts_at", from).lt("starts_at", to).order("starts_at");
      if (status !== "ALL") query = query.eq("status", status);
      const { data, error } = await query;
      if (error) throw error;
      return data as unknown as Row[];
    },
  });
  useRealtimeInvalidate(salon.salon_id, ["appointments"], [["appointments"]]);
  const front = salon.can("owner", "manager", "receptionist");

  return (
    <div>
      <PageHeader title="Appointments" description="Times shown in the salon's time zone." actions={front && <Button onClick={() => setNewOpen(true)}><CalendarPlus />Walk-in / phone booking</Button>} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button variant="outline" size="icon" onClick={() => setDay(addDays(day, -1))} aria-label="Previous day"><ChevronLeft /></Button>
        <Input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} className="w-44" aria-label="Date" />
        <Button variant="outline" size="icon" onClick={() => setDay(addDays(day, 1))} aria-label="Next day"><ChevronRight /></Button>
        <Button variant="ghost" onClick={() => setDay(localISODate(salon.timezone))}>Today</Button>
        <span className="ml-2 font-display text-lg">{formatDate(day, "en")}</span>
        <NativeSelect value={status} onChange={(e) => setStatus(e.target.value)} className="ml-auto w-56" aria-label="Status filter">
          {STATUSES.map((s) => <option key={s} value={s}>{s === "ALL" ? "All statuses" : s.replace("_", " ").toLowerCase()}</option>)}
        </NativeSelect>
      </div>
      {q.isLoading ? <ListSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data?.length ? (
        <EmptyState icon={CalendarX2} title="No appointments" body="Nothing scheduled for this day with this filter." />
      ) : (
        <Card className="divide-y divide-border">
          {q.data.map((a) => <AppointmentRow key={a.id} a={a} canAct={front} />)}
        </Card>
      )}
      {front && <NewAppointmentDialog open={newOpen} onOpenChange={setNewOpen} defaultDay={day} />}
    </div>
  );
}

function AppointmentRow({ a, canAct }: { a: Row; canAct: boolean }) {
  const salon = useCurrentSalon();
  const qc = useQueryClient();
  const toast = useToast();
  const staff = useStaffList(salon.salon_id);
  const [confirm, setConfirm] = React.useState<null | "COMPLETED" | "NO_SHOW" | "CANCELLED">(null);
  const [price, setPrice] = React.useState(String(a.price_quoted));
  const [reason, setReason] = React.useState("");
  const outcome = useMutation({
    mutationFn: (o: string) => rpc("set_appointment_outcome", { p_appointment: a.id, p_outcome: o, p_price_final: o === "COMPLETED" ? Number(price) : null, p_reason: reason || null }),
    onSuccess: (_d, o) => { toast("success", `Marked ${o.toLowerCase().replace("_", " ")}`); setConfirm(null); if (o === "CANCELLED") void kickDispatcher(); qc.invalidateQueries({ queryKey: ["appointments"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  const assign = useMutation({
    mutationFn: (staffId: string) => rpc("assign_staff", { p_appointment: a.id, p_staff: staffId }),
    onSuccess: () => { toast("success", "Stylist assigned"); qc.invalidateQueries({ queryKey: ["appointments"] }); },
    onError: (e) => { toast("error", friendlyError(e)); qc.invalidateQueries({ queryKey: ["appointments"] }); },
  });
  const active = a.status === "APPROVED" || a.status === "RESCHEDULE_REQUESTED";
  return (
    <div className="flex flex-wrap items-center gap-4 p-4">
      <div className="w-28 tabular-nums"><p className="font-medium">{fmtTime(a.starts_at, salon.timezone)}</p><p className="text-xs text-muted">to {fmtTime(a.ends_at, salon.timezone)}</p></div>
      <div className="min-w-40 flex-1">
        <p className="font-medium">{a.customer?.full_name ?? "—"} <span className="font-normal text-muted">· {a.service?.name_en}</span></p>
        <p className="text-xs text-muted">{a.customer?.phone_e164} · {CHANNEL_LABEL[a.channel]} · {a.status === "COMPLETED" ? `${fmtMoney(a.price_final)} charged` : `${fmtMoney(a.price_quoted)} est.`}</p>
      </div>
      {canAct && active ? (
        <NativeSelect className="w-44" value={a.staff_id ?? ""} onChange={(e) => e.target.value && assign.mutate(e.target.value)} aria-label="Stylist">
          <option value="" disabled>Unassigned</option>
          {staff.data?.filter((s) => s.is_active).map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}
        </NativeSelect>
      ) : <span className="w-44 text-sm text-muted">{a.staff?.display_name ?? "Unassigned"}</span>}
      <StatusBadge status={a.status} />
      {canAct && active && (
        <div className="flex gap-1">
          <Button size="sm" variant="success" onClick={() => setConfirm("COMPLETED")}>Complete</Button>
          <Button size="sm" variant="outline" onClick={() => setConfirm("NO_SHOW")}>No-show</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirm("CANCELLED")}>Cancel</Button>
        </div>
      )}
      <ConfirmDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)} loading={outcome.isPending}
        title={confirm === "COMPLETED" ? "Mark as completed" : confirm === "NO_SHOW" ? "Mark as no-show?" : "Cancel this appointment?"}
        description={confirm === "CANCELLED" ? "The customer will be notified." : undefined}
        tone={confirm === "CANCELLED" || confirm === "NO_SHOW" ? "danger" : "success"} confirmLabel="Confirm" onConfirm={() => confirm && outcome.mutate(confirm)}>
        {confirm === "COMPLETED" && <Field label="Amount charged (actual revenue)"><Input type="number" min={0} value={price} onChange={(e) => setPrice(e.target.value)} /></Field>}
        {confirm === "CANCELLED" && <Field label="Reason (sent to customer)"><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>}
      </ConfirmDialog>
    </div>
  );
}

const walkIn = z.object({
  service_id: z.string().uuid("Choose a service"),
  date: z.string().min(10),
  time: z.string().regex(/^\d{2}:\d{2}$/, "Choose a time"),
  name: z.string().trim().min(2, "Name required").max(80),
  phone: z.string().regex(/^[6-9]\d{9}$/, "10-digit mobile number"),
  language: z.enum(["ta", "en"]),
});

function NewAppointmentDialog({ open, onOpenChange, defaultDay }: { open: boolean; onOpenChange: (o: boolean) => void; defaultDay: string }) {
  const salon = useCurrentSalon();
  const services = useServices(salon.salon_id);
  const toast = useToast();
  const qc = useQueryClient();
  const form = useForm<z.infer<typeof walkIn>>({ resolver: zodResolver(walkIn), defaultValues: { date: defaultDay, language: "ta", time: "", name: "", phone: "", service_id: "" } });
  const create = useMutation({
    mutationFn: (v: z.infer<typeof walkIn>) => rpc("staff_create_request", {
      p_salon: salon.salon_id, p_service: v.service_id, p_starts_at: zonedToUtc(v.date, v.time, salon.timezone).toISOString(),
      p_customer_name: v.name, p_phone_e164: `+91${v.phone}`, p_language: v.language, p_notes: null,
    }),
    onSuccess: () => { toast("success", "Request created — approve it in Pending approvals."); onOpenChange(false); form.reset(); qc.invalidateQueries({ queryKey: ["requests"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  const e = form.formState.errors;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Walk-in / phone booking" description="Creates a request in the approval queue so every booking has the same audit trail.">
        <form className="flex flex-col gap-4" onSubmit={form.handleSubmit((v) => create.mutate(v))}>
          <Field label="Service" error={e.service_id?.message}>
            <NativeSelect {...form.register("service_id")}><option value="">Choose…</option>{services.data?.filter((s) => s.is_active).map((s) => <option key={s.id} value={s.id}>{s.name_en}</option>)}</NativeSelect>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date" error={e.date?.message}><Input type="date" {...form.register("date")} /></Field>
            <Field label="Time" error={e.time?.message}><Input type="time" step={300} {...form.register("time")} /></Field>
          </div>
          <Field label="Customer name" error={e.name?.message}><Input {...form.register("name")} /></Field>
          <Field label="Mobile (India)" error={e.phone?.message}><Input inputMode="numeric" placeholder="98765 43210" {...form.register("phone", { setValueAs: (v: string) => v.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "") })} /></Field>
          <Field label="Language for messages"><NativeSelect {...form.register("language")}><option value="ta">Tamil</option><option value="en">English</option></NativeSelect></Field>
          <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button type="submit" loading={create.isPending}>Create request</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
