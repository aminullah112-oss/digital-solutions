import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badge = cva("inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium", {
  variants: {
    tone: {
      neutral: "bg-surface-2 text-muted",
      accent: "bg-accent/15 text-accent",
      success: "bg-success/15 text-success",
      warning: "bg-warning/15 text-warning",
      danger: "bg-danger/15 text-danger",
      champagne: "bg-champagne/15 text-champagne",
    },
  },
  defaultVariants: { tone: "neutral" },
});

export function Badge({ className, tone, ...p }: React.HTMLAttributes<HTMLSpanElement> & VariantProps<typeof badge>) {
  return <span className={cn(badge({ tone }), className)} {...p} />;
}

const STATUS_TONE: Record<string, VariantProps<typeof badge>["tone"]> = {
  PENDING_APPROVAL: "warning", NEEDS_INFO: "warning", ALTERNATIVE_SUGGESTED: "accent", RESCHEDULE_REQUESTED: "accent",
  APPROVED: "success", COMPLETED: "champagne", REJECTED: "danger", CANCELLED: "neutral", NO_SHOW: "danger",
  EXPIRED: "neutral", WITHDRAWN: "neutral", REQUESTED: "neutral",
  SENT: "success", PENDING: "warning", SENDING: "accent", FAILED: "danger", SKIPPED: "neutral",
};
const STATUS_LABEL: Record<string, string> = {
  PENDING_APPROVAL: "Pending approval", NEEDS_INFO: "Needs info", ALTERNATIVE_SUGGESTED: "Alternative offered",
  RESCHEDULE_REQUESTED: "Reschedule requested", NO_SHOW: "No-show",
};
export function StatusBadge({ status }: { status: string }) {
  return <Badge tone={STATUS_TONE[status] ?? "neutral"}>{STATUS_LABEL[status] ?? status.charAt(0) + status.slice(1).toLowerCase()}</Badge>;
}
