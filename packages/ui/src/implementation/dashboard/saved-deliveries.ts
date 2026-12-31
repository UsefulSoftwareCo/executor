import type { WebhookSubscription } from "@executor-js/sdk";

export interface SavedDeliveryCounts {
  readonly waiting: number;
  readonly handled: number;
  readonly failed: number;
  readonly unclear: number;
  readonly expired: number;
}

const turnedOff: readonly WebhookSubscription["status"][] = ["stopping", "disabled", "stopped"];

export const shownCounts = <C extends SavedDeliveryCounts>(
  status: WebhookSubscription["status"],
  saved: C | undefined,
) => (turnedOff.includes(status) ? undefined : saved);

const deliveries = (count: number, compact: boolean) =>
  compact
    ? count.toLocaleString()
    : `${count.toLocaleString()} GitHub ${count === 1 ? "delivery" : "deliveries"}`;

export const savedDeliveryLines = ({
  waiting,
  handled,
  expired,
  failed,
  unclear,
}: SavedDeliveryCounts) => {
  const problems = [
    {
      count: expired,
      label: "Never arrived",
      action: "The app was busy for 24 hours. Redeliver from GitHub if still available.",
    },
    {
      count: failed,
      label: "Failed in the app",
      action: "Fix the app. Check for partial work and redeliver only what’s missing.",
    },
    {
      count: unclear,
      label: "May not have arrived",
      action: "Check the app first. Redeliver only what’s missing.",
    },
  ].filter(({ count }) => count > 0);

  return {
    problems,
    note:
      problems.length > 0
        ? "GitHub may show “Delivered”. Redelivery closes 3 days after the original attempt."
        : undefined,
    waiting: waiting > 0 ? `${deliveries(waiting, problems.length > 0)} waiting` : undefined,
    handled: handled > 0 ? `${deliveries(handled, problems.length > 0)} sent later` : undefined,
  };
};
