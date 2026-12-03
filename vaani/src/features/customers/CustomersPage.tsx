import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Search, Trash2, Users } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from "@/components/ui/feedback";
import { Field, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { CHANNEL_LABEL, fmtDateTime, fmtMoney } from "@/lib/format";
import { cn, friendlyError } from "@/lib/utils";
import { rpc } from "@/lib/actions";
import type { Customer } from "@/types/db";

export default function CustomersPage() {
  const salon = useCurrentSalon();
  const [search, setSearch] = React.useState("");
  const [lang, setLang] = React.useState("");
  const [selected, setSelected] = React.useState<string | null>(null);
  const term = search.trim();
  const q = useQuery({
    queryKey: ["customers", salon.salon_id, term, lang],
    queryFn: async () => {
      let query = supabase.from("customers").select("*").eq("salon_id", salon.salon_id).is("deleted_at", null).order("created_at", { ascending: false }).limit(100);
      if (term) {
        const safe = term.replace(/[%,()]/g, "");
        query = query.or(`full_name.ilike.%${safe}%,phone_e164.ilike.%${safe.replace(/\D/g, "") || safe}%`);
      }
      if (lang) query = query.eq("preferred_language", lang);
      const { data, error } = await query;
      if (error) throw error;
      return data as Customer[];
    },
  });
  const current = q.data?.find((c) => c.id === selected);
  return (
    <div>
      <PageHeader title="Customers" description="Only what's needed to serve them: name, number, language, history and notes." />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-64 flex-1"><Search className="absolute left-3 top-3 size-4 text-muted" /><Input className="pl-9" placeholder="Search name or phone" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search customers" /></div>
        <NativeSelect className="w-44" value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Language"><option value="">All languages</option><option value="ta">Tamil</option><option value="en">English</option></NativeSelect>
      </div>
      {q.isLoading ? <ListSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data?.length ? (
        <EmptyState icon={Users} title={term ? "No matches" : "No customers yet"} body={term ? undefined : "Customers are added automatically when they request a booking."} />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[1fr_1.2fr]">
          <Card className="divide-y divide-border">
            {q.data.map((c) => (
              <button key={c.id} onClick={() => setSelected(c.id)} className={cn("flex w-full items-center justify-between gap-2 p-4 text-left hover:bg-surface-2", selected === c.id && "bg-accent/5")}>
                <span><span className="font-medium">{c.full_name ?? "—"}</span><span className="block text-xs text-muted">{c.phone_e164}</span></span>
                <span className="flex gap-1">{c.preferred_language && <Badge>{c.preferred_language === "ta" ? "தமிழ்" : "EN"}</Badge>}{c.first_channel && <Badge tone="accent">{CHANNEL_LABEL[c.first_channel]}</Badge>}</span>
              </button>
            ))}
          </Card>
          {current ? <CustomerDetail key={current.id} c={current} onErased={() => setSelected(null)} /> : <EmptyState title="Select a customer" />}
        </div>
      )}
    </div>
  );
}

function CustomerDetail({ c, onErased }: { c: Customer; onErased: () => void }) {
  const salon = useCurrentSalon();
  const qc = useQueryClient();
  const toast = useToast();
  const [notes, setNotes] = React.useState(c.notes ?? "");
  const [erase, setErase] = React.useState(false);
  const history = useQuery({
    queryKey: ["customer-history", c.id],
    queryFn: async () => {
      const { data, error } = await supabase.from("appointments").select("id,starts_at,status,price_quoted,price_final,service:services(name_en)").eq("customer_id", c.id).order("starts_at", { ascending: false }).limit(50);
      if (error) throw error;
      return data as unknown as { id: string; starts_at: string; status: string; price_quoted: number; price_final: number | null; service: { name_en: string } | null }[];
    },
  });
  const saveNotes = useMutation({
    mutationFn: async () => { const { error } = await supabase.from("customers").update({ notes: notes || null }).eq("id", c.id); if (error) throw error; },
    onSuccess: () => { toast("success", "Notes saved"); qc.invalidateQueries({ queryKey: ["customers"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  const exportData = useMutation({
    mutationFn: () => rpc<unknown>("export_customer_data", { p_customer: c.id }),
    onSuccess: (data) => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = `customer-${c.id}.json`; a.click();
      URL.revokeObjectURL(url);
    },
    onError: (e) => toast("error", friendlyError(e)),
  });
  const eraseM = useMutation({
    mutationFn: async () => {
      const paths = (await rpc<string[] | null>("erase_customer", { p_customer: c.id })) ?? [];
      if (!paths.length) return { leftover: 0 };
      const { error } = await supabase.storage.from("voice-notes").remove(paths);
      return { leftover: error ? paths.length : 0 };
    },
    onSuccess: ({ leftover }) => {
      if (leftover) toast("error", `Personal data erased, but ${leftover} voice note file(s) could not be deleted. Remove them in Supabase Storage (voice-notes).`);
      else toast("success", "Personal data erased");
      setErase(false); qc.invalidateQueries({ queryKey: ["customers"] }); onErased();
    },
    onError: (e) => toast("error", friendlyError(e)),
  });
  const counts = history.data?.reduce<Record<string, number>>((acc, a) => { const n = a.service?.name_en ?? "?"; acc[n] = (acc[n] ?? 0) + 1; return acc; }, {});
  const top = counts ? Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 3) : [];
  const canPrivacy = salon.can("owner", "manager");
  return (
    <Card className="p-6">
      <h2 className="font-display text-2xl">{c.full_name ?? "—"}</h2>
      <p className="text-sm text-muted">{c.phone_e164} · {c.preferred_language === "ta" ? "Tamil" : c.preferred_language === "en" ? "English" : "Language unknown"} · since {fmtDateTime(c.created_at, salon.timezone)}</p>
      {top.length > 0 && <p className="mt-3 text-sm">Usually books: {top.map(([n, k]) => `${n} (${k})`).join(", ")}</p>}
      <div className="mt-4">
        <Field label="Notes (visible to staff)"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} disabled={!salon.can("owner", "manager", "receptionist")} /></Field>
        {salon.can("owner", "manager", "receptionist") && <Button size="sm" className="mt-2" variant="outline" loading={saveNotes.isPending} onClick={() => saveNotes.mutate()}>Save notes</Button>}
      </div>
      <h3 className="mt-6 font-medium">Appointment history</h3>
      {history.isLoading ? <ListSkeleton rows={2} /> : (
        <ul className="mt-2 divide-y divide-border text-sm">
          {history.data?.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-2 py-2">
              <span>{fmtDateTime(a.starts_at, salon.timezone)} · {a.service?.name_en}</span>
              <span className="flex items-center gap-2">{a.status === "COMPLETED" ? fmtMoney(a.price_final) : ""}<StatusBadge status={a.status} /></span>
            </li>
          ))}
        </ul>
      )}
      {canPrivacy && (
        <div className="mt-6 flex flex-wrap gap-2 border-t border-border pt-4">
          <Button size="sm" variant="outline" onClick={() => exportData.mutate()} loading={exportData.isPending}><Download />Export data (JSON)</Button>
          <Button size="sm" variant="ghost" className="text-danger" onClick={() => setErase(true)}><Trash2 />Erase personal data</Button>
        </div>
      )}
      <ConfirmDialog open={erase} onOpenChange={setErase} tone="danger" confirmLabel="Erase permanently" loading={eraseM.isPending} onConfirm={() => eraseM.mutate()}
        title="Erase this customer's personal data?" description="Name, number, notes and message contents are removed. Anonymised appointment records stay for accounting. This cannot be undone." />
    </Card>
  );
}
