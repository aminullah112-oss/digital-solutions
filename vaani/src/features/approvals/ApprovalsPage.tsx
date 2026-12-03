import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarCheck2, CheckCircle2, Clock, Globe, HelpCircle, MessageCircle, MessageSquareText, Phone, StickyNote, XCircle } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog, Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from "@/components/ui/feedback";
import { Field, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { CHANNEL_LABEL, fmtDateTime, fmtMoney, fmtRelative, fmtTime, localISODate } from "@/lib/format";
import { friendlyError, cn } from "@/lib/utils";
import { kickDispatcher, rpc } from "@/lib/actions";
import type { Staff } from "@/types/db";

const OPEN = ["PENDING_APPROVAL", "NEEDS_INFO", "ALTERNATIVE_SUGGESTED"];
const TYPE_LABEL: Record<string, string> = { NEW_BOOKING: "New booking", RESCHEDULE: "Reschedule", CANCELLATION: "Cancellation", DISCOUNT: "Discount" };

export interface RequestRow {
  id: string; type: string; status: string; channel: string; language: string; summary: string | null; created_at: string;
  requested_starts_at: string | null; proposed_starts_at: string | null; conversation_id: string | null; details: Record<string, unknown>;
  appointment: { id: string; starts_at: string; ends_at: string; status: string; price_quoted: number; customer_notes: string | null; staff_id: string | null; service_id: string;
    service: { name_en: string; name_ta: string | null; duration_minutes: number } | null; staff: { display_name: string } | null } | null;
  customer: { id: string; full_name: string | null; phone_e164: string | null; notes: string | null } | null;
}

export function useRequests(salonId: string, statuses = OPEN) {
  return useQuery({
    queryKey: ["requests", salonId, statuses],
    queryFn: async () => {
      const { data, error } = await supabase.from("appointment_requests")
        .select(`id,type,status,channel,language,summary,created_at,requested_starts_at,proposed_starts_at,conversation_id,details,
          appointment:appointments(id,starts_at,ends_at,status,price_quoted,customer_notes,staff_id,service_id,service:services(name_en,name_ta,duration_minutes),staff:staff(display_name)),
          customer:customers(id,full_name,phone_e164,notes)`)
        .eq("salon_id", salonId).in("status", statuses).order("created_at", { ascending: true });
      if (error) throw error;
      return data as unknown as RequestRow[];
    },
  });
}

export function useStaffList(salonId: string) {
  return useQuery({
    queryKey: ["staff", salonId],
    queryFn: async () => {
      const { data, error } = await supabase.from("staff").select("*").eq("salon_id", salonId).is("deleted_at", null).order("display_name");
      if (error) throw error;
      return data as Staff[];
    },
  });
}

export default function ApprovalsPage() {
  const salon = useCurrentSalon();
  const q = useRequests(salon.salon_id);
  const [selected, setSelected] = React.useState<string | null>(null);
  useRealtimeInvalidate(salon.salon_id, ["appointment_requests"], [["requests"]]);
  const rows = q.data ?? [];
  const current = rows.find((r) => r.id === selected) ?? rows[0] ?? null;

  return (
    <div>
      <PageHeader title="Pending approvals" description="Nothing reaches a customer as confirmed until someone here approves it." />
      {q.isLoading ? <ListSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : rows.length === 0 ? (
        <EmptyState icon={CalendarCheck2} title="All caught up" body="New requests from the website and WhatsApp appear here in real time." />
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,380px)_1fr]">
          <ul className="flex flex-col gap-2" aria-label="Requests">
            {rows.map((r) => (
              <li key={r.id}>
                <button onClick={() => setSelected(r.id)} data-testid="request-row"
                  className={cn("w-full rounded-card border p-4 text-left transition-colors", current?.id === r.id ? "border-accent bg-accent/5" : "border-border bg-surface hover:bg-surface-2")}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{r.customer?.full_name ?? "Unknown customer"}</span>
                    <StatusBadge status={r.status} />
                  </div>
                  <p className="mt-1 text-sm text-muted">{TYPE_LABEL[r.type]} · {r.appointment?.service?.name_en}</p>
                  <p className="mt-1 text-sm">{fmtDateTime(r.requested_starts_at ?? r.appointment?.starts_at, salon.timezone)}</p>
                  <p className="mt-2 text-xs text-muted">{CHANNEL_LABEL[r.channel]} · {r.language === "ta" ? "Tamil" : "English"} · {fmtRelative(r.created_at)}</p>
                </button>
              </li>
            ))}
          </ul>
          {current && <RequestDetail key={current.id} r={current} />}
        </div>
      )}
    </div>
  );
}

function useSlots(salonId: string, serviceId: string | undefined, date: string | null) {
  return useQuery({
    queryKey: ["slots", salonId, serviceId, date],
    enabled: Boolean(serviceId && date),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_available_slots", { p_salon: salonId, p_service: serviceId, p_date: date });
      if (error) throw error;
      return (data ?? []) as { starts_at: string; ends_at: string }[];
    },
  });
}

function RequestDetail({ r }: { r: RequestRow }) {
  const salon = useCurrentSalon();
  const qc = useQueryClient();
  const toast = useToast();
  const staff = useStaffList(salon.salon_id);
  const a = r.appointment!;
  const target = r.requested_starts_at ?? a.starts_at;
  const date = localISODate(salon.timezone, new Date(target));
  const suggestedStaff = (r.details?.suggested_staff_id as string | undefined) ?? a.staff_id ?? "";
  const [staffId, setStaffId] = React.useState<string>(suggestedStaff);
  const [dialog, setDialog] = React.useState<null | "approve" | "reject" | "info" | "alt" | "note">(null);
  const [text, setText] = React.useState("");
  const [altDate, setAltDate] = React.useState(date);
  const [altSlot, setAltSlot] = React.useState("");
  const altSlots = useSlots(salon.salon_id, a.service_id, dialog === "alt" ? altDate : null);
  const transcript = useQuery({
    queryKey: ["transcript", r.conversation_id],
    enabled: Boolean(r.conversation_id),
    queryFn: async () => {
      const { data, error } = await supabase.from("conversation_messages").select("id,sender,content,created_at")
        .eq("conversation_id", r.conversation_id!).order("created_at", { ascending: false }).limit(12);
      if (error) throw error;
      return (data ?? []).reverse();
    },
  });
  const notes = useQuery({
    queryKey: ["approval-logs", r.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("approval_logs").select("id,action,note,created_at").eq("request_id", r.id).order("created_at");
      if (error) throw error;
      return data;
    },
  });

  const isPending = r.type === "NEW_BOOKING" || r.type === "RESCHEDULE";
  // Server-side check that ignores this request's own hold.
  const availability = useQuery({
    queryKey: ["availability", r.id, r.requested_starts_at],
    enabled: isPending,
    queryFn: () => rpc<{ available: boolean; suggested_staff_id: string | null; competing_pending: number }>("check_request_availability", { p_request: r.id }),
  });

  const act = useMutation({
    mutationFn: async (kind: typeof dialog) => {
      if (kind === "approve") return rpc("approve_request", { p_request: r.id, p_staff: staffId || null, p_note: text || null });
      if (kind === "reject") return rpc("reject_request", { p_request: r.id, p_reason: text || null });
      if (kind === "info") return rpc("request_more_info", { p_request: r.id, p_message: text });
      if (kind === "alt") return rpc("suggest_alternative", { p_request: r.id, p_starts_at: altSlot, p_note: text || null });
      if (kind === "note") return rpc("add_internal_note", { p_appointment: a.id, p_note: text, p_request: r.id });
    },
    onSuccess: (_d, kind) => {
      toast("success", { approve: "Approved. The customer is being notified.", reject: "Request rejected. The customer is being notified.", info: "Question sent to the customer.", alt: "Alternative time sent to the customer.", note: "Note added." }[kind!]);
      setDialog(null);
      setText("");
      if (kind !== "note") void kickDispatcher();
      qc.invalidateQueries({ queryKey: ["requests"] });
      qc.invalidateQueries({ queryKey: ["approval-logs", r.id] });
      qc.invalidateQueries({ queryKey: ["pending-count"] });
    },
    onError: (e) => {
      toast("error", friendlyError(e));
      // No optimistic update was applied, so there is nothing to roll back; just refresh.
      qc.invalidateQueries({ queryKey: ["requests"] });
    },
  });

  return (
    <Card className="p-6" data-testid="request-detail">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs uppercase tracking-widest text-champagne">{TYPE_LABEL[r.type]}</p>
          <h2 className="mt-1 font-display text-2xl">{r.customer?.full_name ?? "Unknown customer"}</h2>
          <p className="mt-1 flex items-center gap-2 text-sm text-muted"><Phone className="size-3.5" />{r.customer?.phone_e164 ?? "—"}</p>
        </div>
        <StatusBadge status={r.status} />
      </div>

      <dl className="mt-6 grid gap-4 sm:grid-cols-2">
        <Info label="Requested service" value={`${a.service?.name_en ?? ""}${a.service?.name_ta ? " · " + a.service.name_ta : ""}`} />
        <Info label={r.type === "RESCHEDULE" ? "Move to" : "Preferred date & time"} value={fmtDateTime(target, salon.timezone)} />
        {r.type === "RESCHEDULE" && <Info label="Currently booked" value={fmtDateTime(a.starts_at, salon.timezone)} />}
        <Info label="Channel" value={<span className="inline-flex items-center gap-1.5">{r.channel === "WHATSAPP" ? <MessageCircle className="size-3.5" /> : <Globe className="size-3.5" />}{CHANNEL_LABEL[r.channel]}</span>} />
        <Info label="Language" value={r.language === "ta" ? "Tamil" : "English"} />
        <Info label="Price estimate" value={<>{fmtMoney(a.price_quoted)} <span className="text-xs text-muted">(catalogue price, estimate)</span></>} />
        <Info label="Availability" value={!isPending ? "n/a" : availability.isLoading ? "Checking…" : availability.error ? "Couldn't check" :
          availability.data?.available ? <span className="flex flex-wrap items-center gap-2"><Badge tone="success">A stylist is free</Badge>
            {!!availability.data.competing_pending && <Badge tone="warning">{availability.data.competing_pending} other pending request(s) overlap</Badge>}</span> :
          <Badge tone="danger">No stylist free at this time — suggest another time</Badge>} />
        {r.proposed_starts_at && <Info label="Alternative offered" value={fmtDateTime(r.proposed_starts_at, salon.timezone)} />}
      </dl>

      {(r.summary || a.customer_notes || r.customer?.notes) && (
        <div className="mt-6 space-y-2 rounded-xl bg-surface-2 p-4 text-sm">
          {r.summary && <p><span className="text-muted">Summary: </span>{r.summary}</p>}
          {a.customer_notes && <p><span className="text-muted">Customer notes: </span>{a.customer_notes}</p>}
          {r.customer?.notes && <p><span className="text-muted">CRM notes: </span>{r.customer.notes}</p>}
        </div>
      )}

      {r.conversation_id && (
        <details className="mt-4 rounded-xl border border-border p-4">
          <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium"><MessageSquareText className="size-4" />Conversation</summary>
          <div className="mt-3 max-h-72 space-y-2 overflow-y-auto text-sm">
            {transcript.data?.map((m) => (
              <p key={m.id} className={m.sender === "CUSTOMER" ? "text-fg" : "text-muted"}><b className="mr-1 text-xs uppercase">{m.sender.toLowerCase()}</b>{m.content}</p>
            ))}
          </div>
        </details>
      )}

      {!!notes.data?.length && (
        <div className="mt-4 space-y-1 text-sm">
          {notes.data.map((n) => <p key={n.id} className="text-muted"><StickyNote className="mr-1 inline size-3.5" />{n.action.replace("_", " ").toLowerCase()} · {n.note ?? ""} · {fmtRelative(n.created_at)}</p>)}
        </div>
      )}

      <div className="mt-6 flex flex-col gap-4 border-t border-border pt-6">
        {r.type !== "CANCELLATION" && (
          <Field label="Assign stylist" htmlFor="assign-staff" hint="Leave on Auto to pick a free stylist.">
            <NativeSelect id="assign-staff" value={staffId} onChange={(e) => setStaffId(e.target.value)} data-testid="assign-staff">
              <option value="">Auto (first free stylist)</option>
              {staff.data?.filter((s) => s.is_active).map((s) => <option key={s.id} value={s.id}>{s.display_name}{s.id === suggestedStaff ? " (suggested)" : ""}</option>)}
            </NativeSelect>
          </Field>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="success" onClick={() => setDialog("approve")} data-testid="approve"><CheckCircle2 />Approve</Button>
          <Button variant="danger" onClick={() => setDialog("reject")} data-testid="reject"><XCircle />Reject</Button>
          {r.status !== "ALTERNATIVE_SUGGESTED" && <Button variant="outline" onClick={() => setDialog("info")}><HelpCircle />Request info</Button>}
          {isPending && r.status !== "ALTERNATIVE_SUGGESTED" && <Button variant="outline" onClick={() => setDialog("alt")}><Clock />Suggest another time</Button>}
          <Button variant="ghost" onClick={() => setDialog("note")}><StickyNote />Internal note</Button>
        </div>
      </div>

      <ConfirmDialog open={dialog === "approve"} onOpenChange={(o) => !o && setDialog(null)} tone="success" confirmLabel="Approve and notify customer"
        title={r.type === "CANCELLATION" ? "Approve cancellation?" : "Approve this appointment?"} loading={act.isPending} onConfirm={() => act.mutate("approve")}
        description={`${r.customer?.full_name ?? "The customer"} will be told it is confirmed via ${CHANNEL_LABEL[r.channel]}.`}>
        <Field label="Note (optional, internal)"><Input value={text} onChange={(e) => setText(e.target.value)} /></Field>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "reject"} onOpenChange={(o) => !o && setDialog(null)} tone="danger" confirmLabel="Reject and notify customer"
        title="Reject this request?" loading={act.isPending} onConfirm={() => act.mutate("reject")} description="The reason is shared with the customer.">
        <Field label="Reason"><Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Fully booked that evening" /></Field>
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "info"} onOpenChange={(o) => !o && setDialog(null)} confirmLabel="Send question" title="Ask the customer"
        loading={act.isPending} onConfirm={() => text.trim() && act.mutate("info")} description="Sent as-is to the customer. Write in their language.">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder={r.language === "ta" ? "உதா: முடி நீளமா குட்டையா?" : "e.g. Short or long hair?"} />
      </ConfirmDialog>
      <ConfirmDialog open={dialog === "note"} onOpenChange={(o) => !o && setDialog(null)} confirmLabel="Add note" title="Internal note"
        loading={act.isPending} onConfirm={() => text.trim() && act.mutate("note")} description="Visible to staff only. Saved in the audit trail.">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} />
      </ConfirmDialog>
      <Dialog open={dialog === "alt"} onOpenChange={(o) => !o && setDialog(null)}>
        <DialogContent title="Suggest another time" description="The customer can accept by replying yes; it then comes back here for final approval.">
          <div className="flex flex-col gap-4">
            <Field label="Date"><Input type="date" value={altDate} min={localISODate(salon.timezone)} onChange={(e) => { setAltDate(e.target.value); setAltSlot(""); }} /></Field>
            <Field label="Free slots">
              {altSlots.isLoading ? <p className="text-sm text-muted">Loading…</p> : !altSlots.data?.length ? <p className="text-sm text-muted">No free slots that day.</p> : (
                <div className="flex flex-wrap gap-2">
                  {altSlots.data.map((s) => (
                    <button key={s.starts_at} type="button" onClick={() => setAltSlot(s.starts_at)}
                      className={cn("rounded-lg border px-3 py-1.5 text-sm", altSlot === s.starts_at ? "border-accent bg-accent/15 text-accent" : "border-border hover:bg-surface-2")}>
                      {fmtTime(s.starts_at, salon.timezone)}
                    </button>
                  ))}
                </div>
              )}
            </Field>
            <Field label="Message (optional)"><Input value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
              <Button disabled={!altSlot} loading={act.isPending} onClick={() => act.mutate("alt")}>Send suggestion</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return <div><dt className="text-xs uppercase tracking-wide text-muted">{label}</dt><dd className="mt-1 text-sm">{value}</dd></div>;
}
