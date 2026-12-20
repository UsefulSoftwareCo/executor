import type { Journey } from "../contracts/journey.ts";

export const ownerOnlyCloud = {
  id: "delete-organization.owner-only-cloud",
  feature: "organizations.delete-organization",
  surface: "cloud-web",
  title: "On Cloud, a member is told only an owner can delete the organization",
  instance: "cloud",
  person: "signed-in",
  proves: ["organizations.delete-organization/only-owner"],
  checkpoints: [
    {
      id: "refused",
      behavior: "organizations.delete-organization/only-owner",
      caption: "Settings tells a member that only an organization owner can delete it",
    },
  ],
} as const satisfies Journey;
