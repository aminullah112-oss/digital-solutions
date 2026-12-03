import * as React from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, UserPlus, UserSquare2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { useCurrentSalon } from "@/features/auth/salon-context";
import { useStaffList } from "@/features/approvals/ApprovalsPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { EmptyState, ErrorState, ListSkeleton, PageHeader } from "@/components/ui/feedback";
import { Field, Input, NativeSelect } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { friendlyError } from "@/lib/utils";
import { rpc } from "@/lib/actions";
import type { Role } from "@/types/db";

export default function StaffPage() {
  const salon = useCurrentSalon();
  const staff = useStaffList(salon.salon_id);
  const canEdit = salon.can("owner", "manager");
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const add = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("staff").insert({ salon_id: salon.salon_id, display_name: name.trim(), phone: phone.trim() || null });
      if (error) throw error;
    },
    onSuccess: () => { toast("success", "Stylist added"); setOpen(false); setName(""); setPhone(""); qc.invalidateQueries({ queryKey: ["staff"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  const toggle = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { error } = await supabase.from("staff").update({ is_active: active }).eq("id", id);
      if (error) throw error;
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["staff"] }),
    onError: (e) => toast("error", friendlyError(e)),
  });
  return (
    <div>
      <PageHeader title="Staff" description="Stylists are booked against appointments. Team members are people who log in." actions={canEdit && <Button onClick={() => setOpen(true)}><Plus />Add stylist</Button>} />
      {staff.isLoading ? <ListSkeleton /> : staff.error ? <ErrorState error={staff.error} /> : !staff.data?.length ? (
        <EmptyState icon={UserSquare2} title="No stylists yet" body="At least one stylist is needed before appointments can be approved." action={canEdit && <Button onClick={() => setOpen(true)}><Plus />Add stylist</Button>} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {staff.data.map((s) => (
            <Card key={s.id} className="flex items-center justify-between p-4">
              <div><p className="font-medium">{s.display_name}</p><p className="text-xs text-muted">{s.phone ?? "No phone"}</p></div>
              <div className="flex items-center gap-2">
                {!s.is_active && <Badge>Inactive</Badge>}
                {canEdit && <Button size="sm" variant="ghost" onClick={() => toggle.mutate({ id: s.id, active: !s.is_active })}>{s.is_active ? "Deactivate" : "Activate"}</Button>}
              </div>
            </Card>
          ))}
        </div>
      )}
      {canEdit && <TeamMembers />}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="Add stylist">
          <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); if (name.trim().length >= 1) add.mutate(); }}>
            <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} /></Field>
            <Field label="Phone (optional)"><Input value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
            <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button type="submit" loading={add.isPending}>Add</Button></div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function TeamMembers() {
  const salon = useCurrentSalon();
  const qc = useQueryClient();
  const toast = useToast();
  const members = useQuery({
    queryKey: ["members", salon.salon_id],
    queryFn: async () => {
      const { data, error } = await supabase.from("salon_members").select("id,user_id,role,is_active,created_at").eq("salon_id", salon.salon_id).order("created_at");
      if (error) throw error;
      const ids = data.map((m) => m.user_id);
      const { data: profiles } = await supabase.from("user_profiles").select("id,full_name").in("id", ids);
      return data.map((m) => ({ ...m, name: profiles?.find((p) => p.id === m.user_id)?.full_name ?? null }));
    },
  });
  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState<Role>("receptionist");
  const add = useMutation({
    mutationFn: () => rpc("add_salon_member", { p_salon: salon.salon_id, p_email: email.trim(), p_role: role }),
    onSuccess: () => { toast("success", "Team member added"); setEmail(""); qc.invalidateQueries({ queryKey: ["members"] }); },
    onError: (e) => toast("error", friendlyError(e)),
  });
  const update = useMutation({
    mutationFn: (v: { id: string; role: Role; active: boolean }) => rpc("update_salon_member", { p_member: v.id, p_role: v.role, p_active: v.active }),
    onSuccess: () => { toast("success", "Updated"); qc.invalidateQueries({ queryKey: ["members"] }); },
    onError: (e) => { toast("error", friendlyError(e)); qc.invalidateQueries({ queryKey: ["members"] }); },
  });
  const roles: Role[] = salon.role === "owner" ? ["owner", "manager", "receptionist", "staff"] : ["receptionist", "staff"];
  return (
    <Card className="mt-10">
      <CardHeader><CardTitle>Team logins</CardTitle><CardDescription>Owners and managers manage settings; receptionists approve bookings; staff see the schedule.</CardDescription></CardHeader>
      <CardContent>
        <form className="mb-4 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <div className="min-w-60 flex-1"><Field label="Email of an existing account" hint="They create an account at the login page first."><Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field></div>
          <NativeSelect className="w-40" value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Role">{roles.map((r) => <option key={r} value={r}>{r}</option>)}</NativeSelect>
          <Button type="submit" loading={add.isPending}><UserPlus />Add</Button>
        </form>
        {members.isLoading ? <ListSkeleton rows={2} /> : (
          <ul className="divide-y divide-border">
            {members.data?.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 py-3">
                <span className="flex-1 text-sm">{m.name ?? m.user_id.slice(0, 8)}</span>
                <NativeSelect className="w-40" value={m.role} disabled={!roles.includes(m.role as Role)} onChange={(e) => update.mutate({ id: m.id, role: e.target.value as Role, active: m.is_active })} aria-label="Role">
                  {(["owner", "manager", "receptionist", "staff"] as Role[]).map((r) => <option key={r} value={r} disabled={!roles.includes(r)}>{r}</option>)}
                </NativeSelect>
                <Button size="sm" variant="ghost" disabled={!roles.includes(m.role as Role)} onClick={() => update.mutate({ id: m.id, role: m.role as Role, active: !m.is_active })}>{m.is_active ? "Disable" : "Enable"}</Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
