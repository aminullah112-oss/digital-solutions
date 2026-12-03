import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Globe, MessageCircle, MessagesSquare, Mic, Send, UserRound } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { useRealtimeInvalidate } from "@/hooks/use-realtime";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from "@/components/ui/feedback";
import { Textarea } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { CHANNEL_LABEL, fmtRelative, fmtTime } from "@/lib/format";
import { cn, friendlyError } from "@/lib/utils";
import { kickDispatcher, rpc } from "@/lib/actions";
import type { Conversation, ConversationMessage } from "@/types/db";

type ConvRow = Conversation & { customer: { full_name: string | null; phone_e164: string | null } | null };

export default function ConversationsPage() {
  const salon = useCurrentSalon();
  const [filter, setFilter] = React.useState<"all" | "handoff">("all");
  const [selected, setSelected] = React.useState<string | null>(null);
  const q = useQuery({
    queryKey: ["conversations", salon.salon_id, filter],
    queryFn: async () => {
      let query = supabase.from("conversations").select("*,customer:customers(full_name,phone_e164)")
        .eq("salon_id", salon.salon_id).is("closed_at", null).order("last_message_at", { ascending: false }).limit(50);
      if (filter === "handoff") query = query.eq("mode", "HUMAN");
      const { data, error } = await query;
      if (error) throw error;
      return data as ConvRow[];
    },
  });
  useRealtimeInvalidate(salon.salon_id, ["conversations"], [["conversations"]]);
  const current = q.data?.find((c) => c.id === selected) ?? q.data?.[0];

  return (
    <div>
      <PageHeader title="Live conversations" description="Website and WhatsApp chats. Take over any chat; the AI stays silent until you hand it back." />
      <div className="mb-4 flex gap-2">
        <Button size="sm" variant={filter === "all" ? "default" : "outline"} onClick={() => setFilter("all")}>All</Button>
        <Button size="sm" variant={filter === "handoff" ? "default" : "outline"} onClick={() => setFilter("handoff")}>Needs a person</Button>
      </div>
      {q.isLoading ? <ListSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data?.length ? (
        <EmptyState icon={MessagesSquare} title="No conversations yet" body="Share your assistant link or connect WhatsApp to start receiving chats." />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
          <ul className="flex flex-col gap-2">
            {q.data.map((c) => (
              <li key={c.id}>
                <button onClick={() => setSelected(c.id)} className={cn("w-full rounded-card border p-3 text-left", current?.id === c.id ? "border-accent bg-accent/5" : "border-border bg-surface hover:bg-surface-2")}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2 font-medium">{c.channel === "WHATSAPP" ? <MessageCircle className="size-4 text-success" /> : <Globe className="size-4 text-accent" />}{c.customer?.full_name ?? (c.wa_id ? `+${c.wa_id}` : "Website visitor")}</span>
                    {c.mode === "HUMAN" && <Badge tone="warning">Staff</Badge>}
                  </div>
                  <p className="mt-1 text-xs text-muted">{CHANNEL_LABEL[c.channel]} · {c.language === "ta" ? "Tamil" : c.language === "en" ? "English" : "—"} · {fmtRelative(c.last_message_at)}</p>
                </button>
              </li>
            ))}
          </ul>
          {current && <Thread key={current.id} c={current} />}
        </div>
      )}
    </div>
  );
}

function Thread({ c }: { c: ConvRow }) {
  const salon = useCurrentSalon();
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = React.useState("");
  const msgs = useQuery({
    queryKey: ["messages", c.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("conversation_messages").select("*").eq("conversation_id", c.id).order("created_at").limit(300);
      if (error) throw error;
      return data as ConversationMessage[];
    },
  });
  useRealtimeInvalidate(salon.salon_id, ["conversation_messages"], [["messages", c.id]]);
  const send = useMutation({
    mutationFn: () => rpc("staff_send_message", { p_conversation: c.id, p_text: text.trim() }),
    onSuccess: () => { setText(""); void kickDispatcher(); qc.invalidateQueries({ queryKey: ["messages", c.id] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  const mode = useMutation({
    mutationFn: (m: "AI" | "HUMAN") => rpc("set_conversation_mode", { p_conversation: c.id, p_mode: m }),
    onSuccess: (_d, m) => { toast("success", m === "AI" ? "Handed back to Vaani" : "You've taken over this chat"); qc.invalidateQueries({ queryKey: ["conversations"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  return (
    <Card className="flex h-[70vh] flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-4">
        <div>
          <p className="font-medium">{c.customer?.full_name ?? "Customer"} <span className="text-sm text-muted">{c.customer?.phone_e164 ?? (c.wa_id ? `+${c.wa_id}` : "")}</span></p>
          {c.mode === "HUMAN" && c.handoff_reason && <p className="text-xs text-warning">Handoff: {c.handoff_reason}</p>}
        </div>
        {c.mode === "HUMAN"
          ? <Button size="sm" variant="outline" onClick={() => mode.mutate("AI")} loading={mode.isPending}><Bot />Return to AI</Button>
          : <Button size="sm" variant="outline" onClick={() => mode.mutate("HUMAN")} loading={mode.isPending}><UserRound />Take over</Button>}
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto p-4">
        {msgs.isLoading ? <ListSkeleton rows={3} /> : msgs.data?.map((m) => (
          <div key={m.id} className={cn("flex", m.direction === "IN" ? "justify-start" : "justify-end")}>
            <div className={cn("max-w-[80%] whitespace-pre-line rounded-2xl px-3 py-2 text-sm",
              m.direction === "IN" ? "bg-surface-2" : m.sender === "STAFF" ? "bg-champagne/15" : m.sender === "SYSTEM" ? "border border-border" : "bg-accent/15")}>
              <p className="mb-0.5 text-[10px] uppercase tracking-wide text-muted">{m.sender.toLowerCase()}{m.modality === "VOICE" && <Mic className="ml-1 inline size-3" />} · {fmtTime(m.created_at, salon.timezone)}{m.intent ? ` · ${m.intent}` : ""}</p>
              {m.content}
            </div>
          </div>
        ))}
      </div>
      <form className="flex gap-2 border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); if (text.trim()) send.mutate(); }}>
        <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={1} className="min-h-10" placeholder={c.mode === "HUMAN" ? "Reply to the customer…" : "Reply (the AI keeps answering unless you take over)"} />
        <Button type="submit" size="icon" loading={send.isPending} aria-label="Send"><Send /></Button>
      </form>
    </Card>
  );
}
