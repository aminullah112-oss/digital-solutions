import { useQuery } from "@tanstack/react-query";
import { rpc } from "@/lib/actions";

export interface Summary {
  appointments_total: number; appointments_by_status: Record<string, number>; pending_approvals: number; requests_total: number;
  approval_rate: number | null; rejection_rate: number | null; cancellation_rate: number | null;
  revenue_actual: number; revenue_estimated: number;
  popular_services: { name_en: string; name_ta: string | null; count: number }[];
  new_customers: number; total_customers: number; repeat_customers: number;
  conversations_total: number; conversations_by_language: Record<string, number>; conversations_by_channel: Record<string, number>;
  leads_by_channel: Record<string, number>; handoff_rate: number | null;
  daily: { day: string; booked: number; revenue_actual: number }[];
}

export function useSummary(salonId: string, from: Date, to: Date) {
  return useQuery({
    queryKey: ["analytics", salonId, from.toISOString(), to.toISOString()],
    queryFn: () => rpc<Summary>("analytics_summary", { p_salon: salonId, p_from: from.toISOString(), p_to: to.toISOString() }),
  });
}
