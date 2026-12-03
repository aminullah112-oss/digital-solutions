import * as React from "react";
import { Link } from "react-router";
import { Copy, KeyRound } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input } from "@/components/ui/input";
import { friendlyError } from "@/lib/utils";

/** Platform super admins issue one-time salon invite codes. The server rejects everyone else. */
export default function AdminInvitesPage() {
  const [note, setNote] = React.useState("");
  const [code, setCode] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  const link = code ? `${window.location.origin}/onboard?code=${code}` : "";
  return (
    <main className="mx-auto max-w-xl p-6">
      <Link to="/app" className="text-sm text-muted hover:underline">← Back</Link>
      <h1 className="mt-4 font-display text-3xl">Salon invites</h1>
      <p className="mt-1 text-sm text-muted">Platform administrators only. Each code creates one salon and is shown once.</p>
      <Card className="mt-6 p-6">
        <form className="flex flex-col gap-4" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true); setError(null); setCode(null);
          const { data, error: err } = await supabase.rpc("create_salon_invite", { p_note: note || null });
          setBusy(false);
          if (err) setError(err.message.includes("FORBIDDEN") ? "Your account is not a platform administrator." : friendlyError(err));
          else setCode(data as string);
        }}>
          <Field label="Note (who is this for?)"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} /></Field>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <Button type="submit" loading={busy}><KeyRound />Create invite</Button>
        </form>
        {code && (
          <div className="mt-6 rounded-xl bg-surface-2 p-4">
            <p className="text-sm text-muted">Send this link to the salon owner. It won't be shown again.</p>
            <code className="mt-2 block break-all text-sm">{link}</code>
            <Button size="sm" variant="outline" className="mt-3" onClick={() => navigator.clipboard.writeText(link)}><Copy />Copy link</Button>
          </div>
        )}
      </Card>
    </main>
  );
}
