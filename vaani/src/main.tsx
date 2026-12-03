import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router/dom";
import "./index.css";
import { AuthProvider } from "@/features/auth/auth";
import { SalonProvider } from "@/features/auth/salon-context";
import { ToastProvider } from "@/components/ui/toast";
import { supabaseConfigured } from "@/lib/supabase";
import { router } from "@/routes";

// Apply the saved theme before first paint.
if (localStorage.getItem("vaani.theme") === "light") document.documentElement.classList.add("theme-light");

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (count, error) => count < 2 && !/JWT|permission|FORBIDDEN|42501/i.test(String((error as Error)?.message)),
      refetchOnWindowFocus: true,
    },
  },
});

const root = createRoot(document.getElementById("root")!);
if (!supabaseConfigured) {
  root.render(
    <main style={{ padding: 32, fontFamily: "system-ui" }}>
      <h1>Configuration missing</h1>
      <p>Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY (see .env.example) and rebuild.</p>
    </main>,
  );
} else {
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <SalonProvider>
            <ToastProvider>
              <RouterProvider router={router} />
            </ToastProvider>
          </SalonProvider>
        </AuthProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
