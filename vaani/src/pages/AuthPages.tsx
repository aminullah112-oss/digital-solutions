import * as React from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import { useAuth } from "@/features/auth/auth";
import { useSalon } from "@/features/auth/salon-context";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Field, Input, NativeSelect } from "@/components/ui/input";
import { friendlyError } from "@/lib/utils";

function AuthLayout({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-bg p-4">
      <div className="w-full max-w-md">
        <Link to="/" className="mb-8 block text-center font-display text-3xl text-champagne">Vaani</Link>
        <Card className="p-8">
          <h1 className="font-display text-2xl">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
          <div className="mt-6">{children}</div>
        </Card>
      </div>
    </main>
  );
}

const credentials = z.object({ email: z.string().trim().email("Enter a valid email"), password: z.string().min(8, "At least 8 characters") });
type Credentials = z.infer<typeof credentials>;

export function LoginPage() {
  const { session } = useAuth();
  const location = useLocation();
  const [mode, setMode] = React.useState<"signin" | "signup">("signin");
  const [message, setMessage] = React.useState<{ tone: "error" | "info"; text: string } | null>(null);
  const form = useForm<Credentials>({ resolver: zodResolver(credentials) });
  const from = (location.state as { from?: string } | null)?.from ?? "/app";
  if (session) return <Navigate to={from} replace />;
  const submit = form.handleSubmit(async ({ email, password }) => {
    setMessage(null);
    if (mode === "signin") {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) setMessage({ tone: "error", text: error.message === "Invalid login credentials" ? "Email or password is wrong." : friendlyError(error) });
    } else {
      const { error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: `${window.location.origin}/login` } });
      if (error) setMessage({ tone: "error", text: friendlyError(error) });
      else setMessage({ tone: "info", text: "Check your inbox to confirm your email, then sign in. Your salon owner can then add you to the team." });
    }
  });
  return (
    <AuthLayout title={mode === "signin" ? "Sign in" : "Create an account"} subtitle="For salon owners and staff.">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field label="Email" error={form.formState.errors.email?.message}><Input type="email" autoComplete="email" {...form.register("email")} data-testid="login-email" /></Field>
        <Field label="Password" error={form.formState.errors.password?.message}>
          <Input type="password" autoComplete={mode === "signin" ? "current-password" : "new-password"} {...form.register("password")} data-testid="login-password" />
        </Field>
        {message && <p role={message.tone === "error" ? "alert" : "status"} className={message.tone === "error" ? "text-sm text-danger" : "text-sm text-success"}>{message.text}</p>}
        <Button type="submit" loading={form.formState.isSubmitting} data-testid="login-submit">{mode === "signin" ? "Sign in" : "Create account"}</Button>
      </form>
      <div className="mt-6 flex flex-col gap-2 text-center text-sm">
        <button className="text-accent hover:underline" onClick={() => { setMode(mode === "signin" ? "signup" : "signin"); setMessage(null); }}>
          {mode === "signin" ? "New here? Create an account" : "Already have an account? Sign in"}
        </button>
        <Link to="/auth/forgot" className="text-muted hover:underline">Forgot password?</Link>
        <Link to="/onboard" className="text-muted hover:underline">Have an invite code for a new salon?</Link>
      </div>
    </AuthLayout>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = React.useState("");
  const [state, setState] = React.useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = React.useState<string | null>(null);
  return (
    <AuthLayout title="Reset password" subtitle="We'll email you a link.">
      {state === "sent" ? <p className="text-sm text-success" role="status">If an account exists for {email}, a reset link is on its way.</p> : (
        <form className="flex flex-col gap-4" onSubmit={async (e) => {
          e.preventDefault(); setState("sending"); setError(null);
          const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${window.location.origin}/auth/reset` });
          if (err) { setError(friendlyError(err)); setState("idle"); } else setState("sent");
        }}>
          <Field label="Email"><Input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <Button type="submit" loading={state === "sending"}>Send reset link</Button>
        </form>
      )}
      <Link to="/login" className="mt-6 block text-center text-sm text-muted hover:underline">Back to sign in</Link>
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  const { session, loading } = useAuth();
  const navigate = useNavigate();
  const [pw, setPw] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);
  if (loading) return null;
  if (!session) return <AuthLayout title="Link expired"><p className="text-sm text-muted">This reset link is invalid or has expired. <Link className="text-accent" to="/auth/forgot">Request a new one.</Link></p></AuthLayout>;
  return (
    <AuthLayout title="Choose a new password">
      <form className="flex flex-col gap-4" onSubmit={async (e) => {
        e.preventDefault();
        if (pw.length < 8) { setError("At least 8 characters"); return; }
        setBusy(true);
        const { error: err } = await supabase.auth.updateUser({ password: pw });
        setBusy(false);
        if (err) setError(friendlyError(err)); else navigate("/app", { replace: true });
      }}>
        <Field label="New password" error={error ?? undefined}><Input type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
        <Button type="submit" loading={busy}>Save password</Button>
      </form>
    </AuthLayout>
  );
}

const onboardSchema = z.object({
  code: z.string().trim().min(8, "Enter the invite code you received"),
  salon_name: z.string().trim().min(2).max(120),
  slug: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, "Lowercase letters, digits and hyphens, e.g. glow-studio-chennai"),
  timezone: z.string(),
  phone: z.string().trim().max(30).optional(),
  owner_name: z.string().trim().max(120).optional(),
});
type OnboardValues = z.infer<typeof onboardSchema>;
const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);

/** New salons are created only with an invite code issued by a platform administrator. */
export function OnboardPage() {
  const { session, loading } = useAuth();
  const { setCurrent } = useSalon();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [error, setError] = React.useState<string | null>(null);
  const form = useForm<OnboardValues>({ resolver: zodResolver(onboardSchema), defaultValues: { code: params.get("code") ?? "", timezone: "Asia/Kolkata" } });
  if (loading) return null;
  if (!session) {
    return (
      <AuthLayout title="Set up your salon" subtitle="First create an account (or sign in), confirm your email, then come back to this page with your invite code.">
        <Button asChild className="w-full"><Link to="/login" state={{ from: `/onboard${params.get("code") ? `?code=${encodeURIComponent(params.get("code")!)}` : ""}` }}>Sign in or create account</Link></Button>
      </AuthLayout>
    );
  }
  const submit = form.handleSubmit(async (v) => {
    setError(null);
    const { data, error: err } = await supabase.rpc("onboard_salon", {
      p_code: v.code, p_salon_name: v.salon_name, p_slug: v.slug, p_timezone: v.timezone, p_phone: v.phone || null, p_owner_name: v.owner_name || null,
    });
    if (err) {
      const m = err.message;
      setError(m.includes("INVALID_INVITE") ? "This invite code is invalid, already used or expired." : m.includes("SLUG_TAKEN") || m.includes("duplicate") ? "That link name is taken. Try another." : friendlyError(err));
      return;
    }
    await qc.invalidateQueries({ queryKey: ["my_salons"] });
    setCurrent(data as string);
    navigate("/app/services", { replace: true });
  });
  const e = form.formState.errors;
  return (
    <AuthLayout title="Set up your salon" subtitle="You'll be the owner. You can add services, staff and opening hours next.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label="Invite code" error={e.code?.message}><Input {...form.register("code")} autoComplete="off" /></Field>
        <Field label="Salon name" error={e.salon_name?.message}>
          <Input {...form.register("salon_name", { onChange: (ev) => { if (!form.formState.dirtyFields.slug) form.setValue("slug", slugify(ev.target.value)); } })} />
        </Field>
        <Field label="Booking link name" hint={`${window.location.origin}/s/${form.watch("slug") || "your-salon"}`} error={e.slug?.message}><Input {...form.register("slug")} /></Field>
        <Field label="Your name"><Input {...form.register("owner_name")} /></Field>
        <Field label="Salon phone"><Input {...form.register("phone")} /></Field>
        <Field label="Time zone"><NativeSelect {...form.register("timezone")}><option>Asia/Kolkata</option><option>Asia/Colombo</option><option>Asia/Singapore</option><option>Asia/Kuala_Lumpur</option><option>Asia/Dubai</option><option>Europe/London</option><option>America/Toronto</option></NativeSelect></Field>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <Button type="submit" loading={form.formState.isSubmitting}>Create salon</Button>
      </form>
    </AuthLayout>
  );
}
