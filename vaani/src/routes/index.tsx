import * as React from "react";
import { createBrowserRouter, Link, Navigate, Outlet, useLocation, useRouteError } from "react-router";
import { useAuth } from "@/features/auth/auth";
import { useSalon } from "@/features/auth/salon-context";
import { AppShell } from "@/app/AppShell";
import { Button } from "@/components/ui/button";
import { ErrorState, ListSkeleton } from "@/components/ui/feedback";
import { supabase } from "@/lib/supabase";
import type { Role } from "@/types/db";

const lazy = (f: () => Promise<{ default: React.ComponentType }>) => async () => ({ Component: (await f()).default });

function RequireAuth() {
  const { session, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="p-8"><ListSkeleton /></div>;
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <Outlet />;
}

function RequireSalon() {
  const { current, loading, error } = useSalon();
  if (loading) return <div className="p-8"><ListSkeleton /></div>;
  if (error) return <div className="p-8"><ErrorState error={error} /></div>;
  if (!current) {
    return (
      <main className="mx-auto max-w-lg p-8 text-center">
        <h1 className="font-display text-3xl">No salon yet</h1>
        <p className="mt-3 text-muted">Ask your salon owner to add your email to their team, or set up a new salon with an invite code.</p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button asChild><Link to="/onboard">I have an invite code</Link></Button>
          <Button asChild variant="outline"><Link to="/admin/invites">Platform admin</Link></Button>
          <Button variant="ghost" onClick={() => supabase.auth.signOut()}>Sign out</Button>
        </div>
      </main>
    );
  }
  return <Outlet />;
}

/** Hides pages a role can't use. The server enforces the same rules through RLS and RPC checks. */
function RoleGate({ roles }: { roles: Role[] }) {
  const { can } = useSalon();
  return can(...roles) ? <Outlet /> : <Navigate to="/app" replace />;
}

function RouteError() {
  const error = useRouteError();
  return <div className="p-8"><ErrorState error={error} onRetry={() => window.location.reload()} /></div>;
}

const FRONT_DESK: Role[] = ["owner", "manager", "receptionist"];

export const router = createBrowserRouter([
  { path: "/", lazy: lazy(() => import("@/pages/LandingPage")) },
  { path: "/login", lazy: lazy(() => import("@/pages/AuthPages").then((m) => ({ default: m.LoginPage }))) },
  { path: "/auth/forgot", lazy: lazy(() => import("@/pages/AuthPages").then((m) => ({ default: m.ForgotPasswordPage }))) },
  { path: "/auth/reset", lazy: lazy(() => import("@/pages/AuthPages").then((m) => ({ default: m.ResetPasswordPage }))) },
  { path: "/onboard", lazy: lazy(() => import("@/pages/AuthPages").then((m) => ({ default: m.OnboardPage }))) },
  { path: "/s/:slug", lazy: lazy(() => import("@/features/assistant/AssistantPage")), errorElement: <RouteError /> },
  {
    Component: RequireAuth,
    errorElement: <RouteError />,
    children: [
      { path: "/admin/invites", lazy: lazy(() => import("@/pages/AdminInvitesPage")) },
      {
        Component: RequireSalon,
        children: [{
          path: "/app",
          Component: AppShell,
          errorElement: <RouteError />,
          children: [
            { index: true, lazy: lazy(() => import("@/features/overview/OverviewPage")) },
            { path: "appointments", lazy: lazy(() => import("@/features/appointments/AppointmentsPage")) },
            { path: "customers", lazy: lazy(() => import("@/features/customers/CustomersPage")) },
            { path: "services", lazy: lazy(() => import("@/features/services/ServicesPage")) },
            { path: "staff", lazy: lazy(() => import("@/features/staff/StaffPage")) },
            { path: "availability", lazy: lazy(() => import("@/features/availability/AvailabilityPage")) },
            {
              Component: () => <RoleGate roles={FRONT_DESK} />,
              children: [
                { path: "approvals", lazy: lazy(() => import("@/features/approvals/ApprovalsPage")) },
                { path: "conversations", lazy: lazy(() => import("@/features/conversations/ConversationsPage")) },
                { path: "notifications", lazy: lazy(() => import("@/features/notifications/NotificationsPage")) },
                { path: "analytics", lazy: lazy(() => import("@/features/analytics/AnalyticsPage")) },
              ],
            },
            { Component: () => <RoleGate roles={["owner", "manager"]} />, children: [{ path: "settings", lazy: lazy(() => import("@/features/settings/SettingsPage")) }] },
          ],
        }],
      },
    ],
  },
  { path: "*", element: <main className="grid min-h-dvh place-items-center text-center"><div><h1 className="font-display text-4xl">Not found</h1><Link className="mt-4 block text-accent" to="/">Go home</Link></div></main> },
]);
