import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Copy, ExternalLink } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState, ListSkeleton, PageHeader } from "@/components/ui/feedback";
import { Field, Input, NativeSelect, Textarea } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { friendlyError } from "@/lib/utils";
import { TEMPLATE_EVENTS } from "@/lib/whatsapp-templates";
import { assistantLabel } from "@/features/assistant/copy";

const TIMEZONES = ["Asia/Kolkata", "Asia/Colombo", "Asia/Singapore", "Asia/Kuala_Lumpur", "Asia/Dubai", "Europe/London", "America/Toronto"];

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().max(30).optional(),
  address: z.string().trim().max(300).optional(),
  timezone: z.string().min(1),
  hold_minutes: z.coerce.number().int().min(0).max(1440),
  slot_interval_minutes: z.coerce.number().refine((v) => [5, 10, 15, 20, 30, 60].includes(v), "Choose 5, 10, 15, 20, 30 or 60"),
  booking_horizon_days: z.coerce.number().int().min(1).max(365),
  min_lead_minutes: z.coerce.number().int().min(0).max(10080),
  reminder_hours_before: z.coerce.number().int().min(1).max(168),
  default_language: z.enum(["ta", "en"]),
  ai_enabled: z.boolean(),
  ai_instructions: z.string().max(4000).optional(),
  assistant_owner_name_en: z.string().trim().max(40).regex(/^[^\r\n{}<>"`]*$/, "Letters, spaces and . only").refine((v) => v === "" || v.length >= 2, "At least 2 characters").optional(),
  assistant_owner_name_ta: z.string().trim().max(40).regex(/^[^\r\n{}<>"`]*$/, "Letters, spaces and . only").refine((v) => v === "" || v.length >= 2, "At least 2 characters").optional(),
  templates: z.record(z.string(), z.string().trim().max(512).regex(/^[a-z0-9_]*$/, "Lowercase letters, digits and _ only")),
});
type Values = z.input<typeof schema>;

export default function SettingsPage() {
  const salon = useCurrentSalon();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({
    queryKey: ["settings", salon.salon_id],
    queryFn: async () => {
      const [s, st] = await Promise.all([
        supabase.from("salons").select("name,slug,phone,address,timezone,whatsapp_phone_number_id,tts_voice_id").eq("id", salon.salon_id).single(),
        supabase.from("salon_settings").select("*").eq("salon_id", salon.salon_id).single(),
      ]);
      if (s.error) throw s.error;
      if (st.error) throw st.error;
      return { salon: s.data, settings: st.data };
    },
  });
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    values: q.data && {
      name: q.data.salon.name, phone: q.data.salon.phone ?? "", address: q.data.salon.address ?? "", timezone: q.data.salon.timezone,
      hold_minutes: q.data.settings.hold_minutes, slot_interval_minutes: q.data.settings.slot_interval_minutes,
      booking_horizon_days: q.data.settings.booking_horizon_days, min_lead_minutes: q.data.settings.min_lead_minutes,
      reminder_hours_before: q.data.settings.reminder_hours_before, default_language: q.data.settings.default_language,
      ai_enabled: q.data.settings.ai_enabled, ai_instructions: q.data.settings.ai_instructions ?? "",
      assistant_owner_name_en: q.data.settings.assistant_owner_name_en ?? "", assistant_owner_name_ta: q.data.settings.assistant_owner_name_ta ?? "",
      templates: Object.fromEntries(TEMPLATE_EVENTS.map(({ event }) => [event, (q.data.settings.whatsapp_templates as Record<string, string>)[event] ?? ""])),
    },
  });
  const save = useMutation({
    mutationFn: async (raw: Values) => {
      const v = schema.parse(raw);
      const s = await supabase.from("salons").update({ name: v.name, phone: v.phone || null, address: v.address || null, timezone: v.timezone }).eq("id", salon.salon_id);
      if (s.error) throw s.error;
      const st = await supabase.from("salon_settings").update({
        hold_minutes: v.hold_minutes, slot_interval_minutes: v.slot_interval_minutes, booking_horizon_days: v.booking_horizon_days,
        min_lead_minutes: v.min_lead_minutes, reminder_hours_before: v.reminder_hours_before, default_language: v.default_language,
        ai_enabled: v.ai_enabled, ai_instructions: v.ai_instructions || null,
        assistant_owner_name_en: v.assistant_owner_name_en || null, assistant_owner_name_ta: v.assistant_owner_name_ta || null,
        whatsapp_templates: Object.fromEntries(Object.entries(v.templates).filter(([, name]) => name)),
      }).eq("salon_id", salon.salon_id);
      if (st.error) throw st.error;
    },
    onSuccess: () => { toast("success", "Settings saved"); qc.invalidateQueries({ queryKey: ["settings"] }); qc.invalidateQueries({ queryKey: ["my_salons"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  if (q.isLoading) return <ListSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const e = form.formState.errors;
  const link = `${window.location.origin}/s/${q.data!.salon.slug}`;
  return (
    <div>
      <PageHeader title="Settings" />
      <form className="flex flex-col gap-6" onSubmit={form.handleSubmit((v) => save.mutate(v))}>
        <Card>
          <CardHeader><CardTitle>Your booking link</CardTitle><CardDescription>Share it on Instagram, Google Business and your website.</CardDescription></CardHeader>
          <CardContent className="flex flex-wrap items-center gap-2">
            <code className="rounded-lg bg-surface-2 px-3 py-2 text-sm" data-testid="booking-link">{link}</code>
            <Button type="button" size="sm" variant="outline" onClick={() => navigator.clipboard.writeText(link).then(() => toast("success", "Copied"))}><Copy />Copy</Button>
            <Button type="button" size="sm" variant="ghost" asChild><a href={link} target="_blank" rel="noreferrer"><ExternalLink />Open</a></Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Salon</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" error={e.name?.message}><Input {...form.register("name")} /></Field>
            <Field label="Phone"><Input {...form.register("phone")} /></Field>
            <div className="sm:col-span-2"><Field label="Address"><Textarea {...form.register("address")} /></Field></div>
            <Field label="Time zone" hint="All times are stored in UTC and shown in this zone.">
              <NativeSelect {...form.register("timezone")}>{TIMEZONES.map((t) => <option key={t}>{t}</option>)}</NativeSelect>
            </Field>
            <Field label="Default language"><NativeSelect {...form.register("default_language")}><option value="ta">Tamil</option><option value="en">English</option></NativeSelect></Field>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Booking rules</CardTitle><CardDescription>Requested slots are held while staff decide. An expired hold frees the slot.</CardDescription></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Hold a requested slot for (minutes)" error={e.hold_minutes?.message}><Input type="number" {...form.register("hold_minutes")} /></Field>
            <Field label="Slot interval (minutes)" error={e.slot_interval_minutes?.message}><Input type="number" {...form.register("slot_interval_minutes")} /></Field>
            <Field label="Minimum notice (minutes)" error={e.min_lead_minutes?.message}><Input type="number" {...form.register("min_lead_minutes")} /></Field>
            <Field label="Book up to (days ahead)" error={e.booking_horizon_days?.message}><Input type="number" {...form.register("booking_horizon_days")} /></Field>
            <Field label="Reminder (hours before)" error={e.reminder_hours_before?.message}><Input type="number" {...form.register("reminder_hours_before")} /></Field>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Assistant</CardTitle><CardDescription>The assistant never confirms bookings, never quotes prices outside your service list and never offers discounts.</CardDescription></CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Assistant speaks for (name)" hint="e.g. the owner's name. Leave empty to use Vaani." error={e.assistant_owner_name_en?.message}>
                <Input placeholder="Gopinath" data-testid="owner-name-en" {...form.register("assistant_owner_name_en")} />
              </Field>
              <Field label="Same name in Tamil" hint="Used in Tamil replies. Falls back to the English name." error={e.assistant_owner_name_ta?.message}>
                <Input lang="ta" placeholder="கோபிநாத்" {...form.register("assistant_owner_name_ta")} />
              </Field>
            </div>
            <p className="text-sm text-muted" data-testid="persona-preview">
              Customers see: <span className="text-fg">"I'm {assistantLabel({ owner_name_en: form.watch("assistant_owner_name_en"), owner_name_ta: form.watch("assistant_owner_name_ta") }, "en")}."</span>{" "}
              The words "AI assistant" are always included, so customers know they are talking to an AI, even in a cloned voice.
            </p>
            <p className="text-sm text-muted" data-testid="voice-status">
              Spoken replies: <span className="text-fg">{q.data!.salon.tts_voice_id ? "custom voice linked" : "standard voice"}</span>.
              {" "}A cloned voice is linked by your platform administrator, only with the written consent of the person whose voice it is.
            </p>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" {...form.register("ai_enabled")} />Assistant answers customers automatically</label>
            <Field label="Extra instructions for this salon" hint="e.g. parking details, 'ask about hair length for colouring'. Customers never see this text." error={e.ai_instructions?.message}>
              <Textarea rows={5} {...form.register("ai_instructions")} />
            </Field>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>WhatsApp</CardTitle>
            <CardDescription>
              {q.data!.salon.whatsapp_phone_number_id ? `Connected number id: ${q.data!.salon.whatsapp_phone_number_id}.` : "Not connected. Your platform administrator links your WhatsApp Business number."}
              {" "}Outside 24 hours of the customer's last message WhatsApp only allows approved templates. Enter the template name approved in Meta Business Manager for each event; events without one are not sent on WhatsApp after 24 hours.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {TEMPLATE_EVENTS.map(({ event, label, suggested }) => (
              <Field key={event} label={label} error={e.templates?.[event]?.message}><Input placeholder={suggested} {...form.register(`templates.${event}`)} /></Field>
            ))}
          </CardContent>
        </Card>
        <div className="sticky bottom-4 flex justify-end"><Button type="submit" size="lg" loading={save.isPending} disabled={!form.formState.isDirty}>Save settings</Button></div>
      </form>
    </div>
  );
}
