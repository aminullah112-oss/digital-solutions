import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Pencil, Plus, Scissors, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { useStaffList } from "@/features/approvals/ApprovalsPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog, Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from "@/components/ui/feedback";
import { Field, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { fmtMoney } from "@/lib/format";
import { friendlyError } from "@/lib/utils";
import type { Service } from "@/types/db";

export function useServices(salonId: string) {
  return useQuery({
    queryKey: ["services", salonId],
    queryFn: async () => {
      const { data, error } = await supabase.from("services").select("*").eq("salon_id", salonId).is("deleted_at", null).order("name_en");
      if (error) throw error;
      return (data as Service[]).map((s) => ({ ...s, price: Number(s.price), promo_price: s.promo_price == null ? null : Number(s.promo_price) }));
    },
  });
}

function useCategories(salonId: string) {
  return useQuery({
    queryKey: ["categories", salonId],
    queryFn: async () => {
      const { data, error } = await supabase.from("service_categories").select("id,name_en,name_ta").eq("salon_id", salonId).is("deleted_at", null).order("sort_order");
      if (error) throw error;
      return data;
    },
  });
}

const schema = z.object({
  name_en: z.string().trim().min(1, "Required").max(120),
  name_ta: z.string().trim().max(120).optional(),
  description_en: z.string().max(1000).optional(),
  description_ta: z.string().max(1000).optional(),
  category: z.string().optional(),
  price: z.coerce.number().min(0, "Must be 0 or more"),
  promo_price: z.union([z.literal(""), z.coerce.number().min(0)]).optional(),
  promo_valid_until: z.string().optional(),
  duration_minutes: z.coerce.number().int().min(5, "At least 5 minutes").max(600),
  aliases: z.string().optional(),
  is_active: z.boolean(),
  staff_ids: z.array(z.string()),
}).refine((v) => v.promo_price === "" || v.promo_price == null || Number(v.promo_price) < v.price, { path: ["promo_price"], message: "Promo price must be lower than the regular price" });
type FormValues = z.input<typeof schema>;

export default function ServicesPage() {
  const salon = useCurrentSalon();
  const q = useServices(salon.salon_id);
  const [editing, setEditing] = React.useState<Service | "new" | null>(null);
  const [deleting, setDeleting] = React.useState<Service | null>(null);
  const canEdit = salon.can("owner", "manager");
  const qc = useQueryClient();
  const toast = useToast();
  const del = useMutation({
    mutationFn: async (s: Service) => {
      const { error } = await supabase.from("services").update({ deleted_at: new Date().toISOString(), is_active: false }).eq("id", s.id);
      if (error) throw error;
    },
    onSuccess: () => { toast("success", "Service removed"); setDeleting(null); qc.invalidateQueries({ queryKey: ["services"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  return (
    <div>
      <PageHeader title="Services & prices" description="Vaani only quotes prices from this list. Discounts always go to staff." actions={canEdit && <Button onClick={() => setEditing("new")}><Plus />Add service</Button>} />
      {q.isLoading ? <ListSkeleton /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : !q.data?.length ? (
        <EmptyState icon={Scissors} title="No services yet" body="Add haircut, facial, beard trim… with Tamil and English names." action={canEdit && <Button onClick={() => setEditing("new")}><Plus />Add your first service</Button>} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {q.data.map((s) => (
            <Card key={s.id} className="flex flex-col p-5">
              <div className="flex items-start justify-between gap-2">
                <div><p className="font-display text-lg">{s.name_en}</p>{s.name_ta && <p className="text-sm text-muted" lang="ta">{s.name_ta}</p>}</div>
                {!s.is_active && <Badge>Hidden</Badge>}
              </div>
              <p className="mt-3 text-2xl font-semibold">{fmtMoney(s.promo_price ?? s.price)} {s.promo_price != null && <span className="text-sm font-normal text-muted line-through">{fmtMoney(s.price)}</span>}</p>
              <p className="text-sm text-muted">{s.duration_minutes} min</p>
              {s.aliases.length > 0 && <p className="mt-2 text-xs text-muted">Also understood as: {s.aliases.join(", ")}</p>}
              {canEdit && <div className="mt-auto flex gap-2 pt-4"><Button size="sm" variant="outline" onClick={() => setEditing(s)}><Pencil />Edit</Button><Button size="sm" variant="ghost" onClick={() => setDeleting(s)}><Trash2 />Remove</Button></div>}
            </Card>
          ))}
        </div>
      )}
      {editing && <ServiceDialog service={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)} tone="danger" title={`Remove ${deleting?.name_en}?`} confirmLabel="Remove"
        description="Existing appointments keep their history. Customers can no longer book it." loading={del.isPending} onConfirm={() => deleting && del.mutate(deleting)} />
    </div>
  );
}

function ServiceDialog({ service, onClose }: { service: Service | null; onClose: () => void }) {
  const salon = useCurrentSalon();
  const qc = useQueryClient();
  const toast = useToast();
  const staff = useStaffList(salon.salon_id);
  const cats = useCategories(salon.salon_id);
  const assigned = useQuery({
    queryKey: ["staff-services", service?.id],
    enabled: Boolean(service),
    queryFn: async () => {
      const { data, error } = await supabase.from("staff_services").select("staff_id").eq("service_id", service!.id);
      if (error) throw error;
      return data.map((d) => d.staff_id as string);
    },
  });
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    values: {
      name_en: service?.name_en ?? "", name_ta: service?.name_ta ?? "", description_en: service?.description_en ?? "", description_ta: service?.description_ta ?? "",
      category: service?.category_id ?? "", price: service?.price ?? 0, promo_price: service?.promo_price ?? "", promo_valid_until: service?.promo_valid_until ?? "",
      duration_minutes: service?.duration_minutes ?? 30, aliases: service?.aliases.join(", ") ?? "", is_active: service?.is_active ?? true, staff_ids: assigned.data ?? [],
    },
  });
  const save = useMutation({
    mutationFn: async (raw: FormValues) => {
      const v = schema.parse(raw);
      let categoryId: string | null = null;
      if (v.category?.startsWith("new:")) {
        const { data, error } = await supabase.from("service_categories").insert({ salon_id: salon.salon_id, name_en: v.category.slice(4) }).select("id").single();
        if (error) throw error;
        categoryId = data.id;
      } else categoryId = v.category || null;
      const row = {
        salon_id: salon.salon_id, name_en: v.name_en, name_ta: v.name_ta || null, description_en: v.description_en || null, description_ta: v.description_ta || null,
        category_id: categoryId, price: v.price, promo_price: v.promo_price === "" || v.promo_price == null ? null : Number(v.promo_price),
        promo_valid_until: v.promo_valid_until || null, duration_minutes: v.duration_minutes, is_active: v.is_active,
        aliases: (v.aliases ?? "").split(",").map((a) => a.trim()).filter(Boolean),
      };
      const res = service ? await supabase.from("services").update(row).eq("id", service.id).select("id").single() : await supabase.from("services").insert(row).select("id").single();
      if (res.error) throw res.error;
      const id = res.data.id;
      const del = await supabase.from("staff_services").delete().eq("service_id", id);
      if (del.error) throw del.error;
      if (v.staff_ids.length) {
        const ins = await supabase.from("staff_services").insert(v.staff_ids.map((sid) => ({ salon_id: salon.salon_id, staff_id: sid, service_id: id })));
        if (ins.error) throw ins.error;
      }
    },
    onSuccess: () => { toast("success", "Saved"); qc.invalidateQueries({ queryKey: ["services"] }); qc.invalidateQueries({ queryKey: ["staff-services"] }); onClose(); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  const e = form.formState.errors;
  const [newCat, setNewCat] = React.useState("");
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={service ? "Edit service" : "Add service"} className="max-w-2xl">
        <form className="grid gap-4 sm:grid-cols-2" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
          <Field label="Name (English)" error={e.name_en?.message}><Input {...form.register("name_en")} /></Field>
          <Field label="Name (Tamil)" error={e.name_ta?.message}><Input lang="ta" {...form.register("name_ta")} placeholder="ஹேர் கட்" /></Field>
          <Field label="Price (₹)" error={e.price?.message}><Input type="number" min={0} step="1" {...form.register("price")} /></Field>
          <Field label="Duration (minutes)" error={e.duration_minutes?.message}><Input type="number" min={5} step={5} {...form.register("duration_minutes")} /></Field>
          <Field label="Promotional price (optional)" error={e.promo_price?.message as string | undefined}><Input type="number" min={0} {...form.register("promo_price")} /></Field>
          <Field label="Promo valid until"><Input type="date" {...form.register("promo_valid_until")} /></Field>
          <Field label="Category">
            <NativeSelect {...form.register("category")}>
              <option value="">None</option>
              {cats.data?.map((c) => <option key={c.id} value={c.id}>{c.name_en}</option>)}
              {newCat && <option value={`new:${newCat}`}>New: {newCat}</option>}
            </NativeSelect>
            <Input className="mt-2" placeholder="Or type a new category" value={newCat} onChange={(ev) => { setNewCat(ev.target.value); form.setValue("category", ev.target.value ? `new:${ev.target.value}` : ""); }} />
          </Field>
          <Field label="Other words customers use" hint="Comma separated, e.g. mudi vettu, cutting"><Input {...form.register("aliases")} /></Field>
          <div className="sm:col-span-2"><Field label="Description (English)"><Textarea {...form.register("description_en")} /></Field></div>
          <div className="sm:col-span-2"><Field label="Description (Tamil)"><Textarea lang="ta" {...form.register("description_ta")} /></Field></div>
          <fieldset className="sm:col-span-2">
            <legend className="text-sm font-medium">Stylists who do this</legend>
            <p className="mb-2 text-xs text-muted">None selected = any stylist.</p>
            <div className="flex flex-wrap gap-3">
              {staff.data?.filter((s) => s.is_active).map((s) => (
                <label key={s.id} className="flex items-center gap-2 text-sm"><input type="checkbox" value={s.id} {...form.register("staff_ids")} />{s.display_name}</label>
              ))}
            </div>
          </fieldset>
          <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" {...form.register("is_active")} />Bookable (visible to customers)</label>
          <div className="flex justify-end gap-2 sm:col-span-2"><Button type="button" variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" loading={save.isPending}>Save</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
