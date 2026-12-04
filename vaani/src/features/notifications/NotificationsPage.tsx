import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, CheckCheck, RotateCcw } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from "@/components/ui/feedback";
import { NativeSelect } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { fmtDateTime } from "@/lib/format";
import { friendlyError } from "@/lib/utils";
import { kickDispatcher, rpc } from "@/lib/actions";
import type { NotificationRow } from "@/types/db";

const STATUS_TONE: Record<string, "neutral" | "success" | "warning" | "danger" | "accent"> = {
  PENDING: "warning", SENDING: "accent", SENT: "success", FAILED: "danger", SKIPPED: "neutral",
};
const EVENT_LABEL: Record<string, string> = {
  REQUEST_RECEIVED: "Request received", APPROVAL_REQUIRED: "New request to approve", APPROVED: "Booking approved", REJECTED: "Booking declined",
  INFO_REQUESTED: "More info requested", ALTERNATIVE_SUGGESTED: "Another time suggested", CANCELLED: "Cancelled", REMINDER: "Reminder",
  HANDOFF_REQUIRED: "Customer wants a person", STAFF_MESSAGE: "Staff message",
};

export default function NotificationsPage() {
  const salon = useCurrentSalon();
  const [status, setStatus] = React.useState("");
  const [channel, setChannel] = React.useState("");
  const [retrying, setRetrying] = React.useState<NotificationRow | null>(null);
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ["notifications", salon.salon_id, status, channel],
    queryFn: async () => {
      let query = supabase.from("notifications")
        .select("id,event,channel,status,attempts,last_error,recipient,created_at,sent_at,read_at,request_id,appointment_id,conversation_id")
        .eq("salon_id", salon.salon_id).order("created_at", { ascending: false }).limit(200);
      if (status) query = query.eq("status", status);
      if (channel) query = query.eq("channel", channel);
      const { data, error } = await query;
      if (error) throw error;
      return data as (NotificationRow & { read_at: string | null })[];
    },
  });
  useRealtimeInvalidate(salon.salon_id, ["notifications"], [["notifications"]]);
  const markRead = useMutation({
    mutationFn: () => rpc<number>("mark_dashboard_notifications_read", { p_salon: salon.salon_id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications"] }),
    onError: (e) => toast("error", friendlyError(e)),
  });
  const retry = useMutation({
    mutationFn: (id: string) => rpc("retry_notification", { p_id: id }),
    onSuccess: () => { toast("success", "Queued again"); setRetrying(null); void kickDispatcher(); qc.invalidateQueries({ queryKey: ["notifications"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  return (
    <div>
      <PageHeader title="Notifications" description="Every message Vaani sends goes through this outbox, only after a decision is saved."
        actions={<Button variant="outline" onClick={() => markRead.mutate()} loading={markRead.isPending}><CheckCheck />Mark alerts read</Button>} />
      <div className="mb-4 flex flex-wrap gap-2">
        <NativeSelect className="w-44" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All statuses</option>{Object.keys(STATUS_TONE).map((s) => <option key={s}>{s}</option>)}
        </NativeSelect>
        <NativeSelect className="w-44" value={channel} onChange={(e) => setChannel(e.target.value)} aria-label="Channel">
          <option value="">All channels</option><option value="WHATSAPP">WhatsApp</option><option value="WEB">Website</option><option value="DASHBOARD">Dashboard</option>
        </NativeSelect>
      </div>
      {q.isLoading ? <ListSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data?.length ? (
        <EmptyState icon={Bell} title="Nothing here yet" body="Notifications appear when requests arrive and when staff make decisions." />
      ) : (
        <Card className="divide-y divide-border">
          {q.data.map((n) => (
            <div key={n.id} className="flex flex-wrap items-center gap-3 p-4" data-testid="notification-row">
              <div className="min-w-56 flex-1">
                <p className="font-medium">{EVENT_LABEL[n.event] ?? n.event}{n.channel === "DASHBOARD" && !n.read_at && <span className="ml-2 inline-block size-2 rounded-full bg-accent" aria-label="unread" />}</p>
                <p className="text-xs text-muted">{fmtDateTime(n.created_at, salon.timezone)} · {n.channel}{n.recipient ? ` · ${n.recipient}` : ""}{n.attempts > 0 ? ` · ${n.attempts} attempt(s)` : ""}</p>
                {n.last_error && <p className="mt-1 text-xs text-danger">{n.last_error}</p>}
              </div>
              <Badge tone={STATUS_TONE[n.status]}>{n.status}</Badge>
              {n.status === "FAILED" && <Button size="sm" variant="outline" onClick={() => setRetrying(n)}><RotateCcw />Retry</Button>}
            </div>
          ))}
        </Card>
      )}
      <ConfirmDialog open={!!retrying} onOpenChange={(o) => !o && setRetrying(null)} title="Send this notification again?" confirmLabel="Retry"
        description="If the earlier attempt failed after the provider accepted it, the customer may receive it twice. Check the error first."
        loading={retry.isPending} onConfirm={() => retrying && retry.mutate(retrying.id)} />
    </div>
  );
}
