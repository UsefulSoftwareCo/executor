import type { Journey } from "../contracts/journey.ts";
import { onBoth } from "./hosted-pair.ts";

export const rename = onBoth({
  prefix: "profile",
  name: "rename",
  feature: "profile.profile",
  title: (product) => `Changing your name on ${product} shows Saved and in the account menu`,
  proves: ["profile.profile/change-name"],
  checkpoints: [
    {
      id: "saved",
      behavior: "profile.profile/change-name",
      caption: "Saving a new name says Saved",
    },
    {
      id: "reloaded",
      behavior: "profile.profile/change-name",
      caption: "After a reload the account menu shows the new name",
    },
  ],
});

export const organizationsCloud = {
  id: "profile.organizations-cloud",
  feature: "profile.profile",
  surface: "cloud-web",
  title: "Your organizations on Cloud lists your team, and it opens from the switcher",
  instance: "cloud",
  person: "signed-in",
  proves: ["profile.profile/organizations-listed"],
  checkpoints: [
    {
      id: "listed",
      behavior: "profile.profile/organizations-listed",
      caption: "Your organizations lists the team you belong to",
    },
    {
      id: "opened",
      behavior: "profile.profile/organizations-listed",
      caption: "Open beside it opens the team: its pages name it in the switcher",
    },
  ],
} as const satisfies Journey;
