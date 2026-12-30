import type { Feature } from "../../contracts/feature.ts";
import { orgApi, orgRoute, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "billing.plans",
  title: "Billing",
  summary: "See the organization's plan, change it, and manage payment, on Executor Cloud only.",
  reaches: [
    reach("cloud-web", ["Sidebar", "Settings", "Open billing"], [orgRoute("/organization")]),
    reach(
      "cloud-web",
      ["Sidebar", "Billing", "Change plan, Manage billing, Contact sales"],
      [
        orgRoute("/billing"),
        orgApi("GET", "/billing"),
        orgApi("POST", "/billing/checkout"),
        orgApi("POST", "/billing/portal"),
      ],
    ),
  ],
  behaviors: [
    {
      id: "current-plan",
      outcome: "works",
      observed: "The page shows the current plan, including a trial, and the plans available.",
      proof: "The plan marked Current plan matches the organization's subscription.",
    },
    {
      id: "change-plan",
      outcome: "works",
      observed:
        "Change plan goes to payment and back, showing Waiting for payment confirmation until the change is confirmed.",
      proof: "The new plan is marked Current plan, and member limits follow it.",
    },
    {
      id: "manage-billing",
      outcome: "works",
      observed:
        "Manage billing opens the payment provider's billing settings for the organization.",
      proof: "The billing settings page opens for the same organization.",
    },
    {
      id: "only-admins",
      outcome: "refuses",
      observed:
        "Members who are not owners or admins are told that only organization owners and admins can manage billing.",
      proof: "No plan change can be started.",
    },
    {
      id: "billing-unavailable",
      outcome: "fails",
      observed:
        "When billing cannot be loaded, the page says Billing unavailable or Plans unavailable and offers to try again.",
      proof: "The current plan is unchanged.",
    },
  ],
};
