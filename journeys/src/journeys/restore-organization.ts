import type { Journey } from "../contracts/journey.ts";

export const restoreCloud = {
  id: "restore-organization.restore-cloud",
  feature: "organizations.restore-organization",
  surface: "cloud-web",
  title: "On Cloud, an owner restores the organization they deleted",
  instance: "cloud",
  person: "signed-in",
  proves: ["organizations.restore-organization/restore"],
  checkpoints: [
    {
      id: "asked",
      behavior: "organizations.restore-organization/restore",
      caption: "Before it is deleted, the owner reads for how long it can be restored",
    },
    {
      id: "deleted",
      behavior: "organizations.restore-organization/restore",
      caption: "The profile lists the deleted organization and until when it can be restored",
    },
    {
      id: "restored",
      behavior: "organizations.restore-organization/restore",
      caption: "After Restore it is one of the owner's organizations again",
    },
  ],
} as const satisfies Journey;

export const eraseCloud = {
  id: "restore-organization.erase-cloud",
  feature: "organizations.restore-organization",
  surface: "cloud-web",
  title: "On Cloud, an owner erases a deleted organization without waiting",
  instance: "cloud",
  person: "signed-in",
  proves: ["organizations.restore-organization/erase-early"],
  checkpoints: [
    {
      id: "confirm",
      behavior: "organizations.restore-organization/erase-early",
      caption: "Erasing it early asks for the organization URL and accepts no other",
    },
    {
      id: "erased",
      behavior: "organizations.restore-organization/erase-early",
      caption: "Afterwards the profile offers nothing to restore",
    },
    {
      id: "reloaded",
      behavior: "organizations.restore-organization/erase-early",
      caption: "It stays that way when the profile is loaded again",
    },
  ],
} as const satisfies Journey;
