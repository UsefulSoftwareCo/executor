import type { Journey } from "../contracts/journey.ts";
import { onBoth } from "./hosted-pair.ts";

export const rename = onBoth({
  prefix: "organization-settings",
  name: "rename",
  feature: "organizations.organization-settings",
  title: (product) => `Rename an organization on ${product}`,
  proves: ["organizations.organization-settings/rename"],
  checkpoints: [
    {
      id: "renamed",
      behavior: "organizations.organization-settings/rename",
      caption: "Saving a new name shows Saved and the new name",
    },
  ],
});

export const url = onBoth({
  prefix: "organization-settings",
  name: "url",
  feature: "organizations.organization-settings",
  title: (product) => `Change an organization's URL on ${product}, after a bad handle is refused`,
  proves: [
    "organizations.organization-settings/invalid-handle-refused",
    "organizations.organization-settings/change-url",
  ],
  checkpoints: [
    {
      id: "refused",
      behavior: "organizations.organization-settings/invalid-handle-refused",
      caption: "A handle with capitals and spaces is refused",
    },
    {
      id: "changed",
      behavior: "organizations.organization-settings/change-url",
      caption: "A valid handle becomes the organization's address",
    },
  ],
});

export const iconSelfHost = {
  id: "organization-settings.icon-self-host",
  feature: "organizations.organization-settings",
  surface: "self-host-web",
  title:
    "On self-host, an uploaded icon is shown in the organization menu, and Remove icon clears it",
  instance: "self-host",
  person: "signed-in",
  proves: ["organizations.organization-settings/upload-icon"],
  checkpoints: [
    {
      id: "uploaded",
      behavior: "organizations.organization-settings/upload-icon",
      caption: "After saving and a reload, the organization menu shows the new icon",
    },
    {
      id: "removed",
      behavior: "organizations.organization-settings/upload-icon",
      caption: "Remove icon and Save go back to the organization's initial",
    },
  ],
} as const satisfies Journey;
