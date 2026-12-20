import type { Journey } from "../contracts/journey.ts";
import { onBoth } from "./hosted-pair.ts";

export const noAccess = onBoth({
  prefix: "switch-organization",
  name: "no-access",
  feature: "organizations.switch-organization",
  title: (product) =>
    `Opening an organization you are not in on ${product} says you have no access`,
  proves: ["organizations.switch-organization/no-access"],
  checkpoints: [
    {
      id: "refused",
      behavior: "organizations.switch-organization/no-access",
      caption: "An organization that does not exist cannot be opened",
    },
  ],
});

export const switchCloud = {
  id: "switch-organization.switch-cloud",
  feature: "organizations.switch-organization",
  surface: "cloud-web",
  title: "On Cloud, choosing another organization in the switcher opens its Apps page",
  instance: "cloud",
  person: "signed-in",
  proves: ["organizations.switch-organization/switch"],
  checkpoints: [
    {
      id: "switched",
      behavior: "organizations.switch-organization/switch",
      caption:
        "The chosen organization opens under its handle, and its pages name it in the switcher",
    },
  ],
} as const satisfies Journey;

export const noOrganizationSelfHost = {
  id: "switch-organization.no-org-self-host",
  feature: "organizations.switch-organization",
  surface: "self-host-web",
  title: "On self-host, someone removed from the only organization is told they have no access",
  instance: "self-host",
  person: "signed-in",
  proves: ["organizations.switch-organization/no-organization-on-instance"],
  checkpoints: [
    {
      id: "no-access",
      behavior: "organizations.switch-organization/no-organization-on-instance",
      caption: "Signing in is refused: access was denied, contact an administrator",
    },
  ],
} as const satisfies Journey;
