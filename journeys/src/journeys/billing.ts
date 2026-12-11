import type { Journey } from "../contracts/journey.ts";

export const currentCloud = {
  id: "billing.current-cloud",
  feature: "billing.plans",
  surface: "cloud-web",
  title: "On Cloud, Billing shows the organization's current plan and the plans it can change to",
  instance: "cloud",
  person: "signed-in",
  proves: ["billing.plans/current-plan"],
  checkpoints: [
    {
      id: "plans",
      behavior: "billing.plans/current-plan",
      caption:
        "A new organization is on Free, marked Current plan, beside Team's trial and Enterprise",
    },
  ],
} as const satisfies Journey;

export const memberCloud = {
  id: "billing.member-cloud",
  feature: "billing.plans",
  surface: "cloud-web",
  title: "On Cloud, a member who is not an owner or admin cannot change the plan",
  instance: "cloud",
  person: "signed-in",
  proves: ["billing.plans/only-admins"],
  checkpoints: [
    {
      id: "refused",
      behavior: "billing.plans/only-admins",
      caption: "Billing tells a member that only owners and admins can change the plan",
    },
  ],
} as const satisfies Journey;
