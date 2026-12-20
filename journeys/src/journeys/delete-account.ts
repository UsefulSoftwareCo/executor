import type { Journey } from "../contracts/journey.ts";

export const previewCloud = {
  id: "delete-account.preview-cloud",
  feature: "profile.delete-account",
  surface: "cloud-web",
  title: "On Cloud, deleting your account first shows what happens to each organization",
  instance: "cloud",
  person: "signed-in",
  proves: ["profile.delete-account/preview-effects"],
  checkpoints: [
    {
      id: "preview",
      behavior: "profile.delete-account/preview-effects",
      caption: "Your only organization is listed as deleted with everything in it",
    },
    {
      id: "confirm",
      behavior: "profile.delete-account/preview-effects",
      caption: "The confirmation repeats it and asks for your email",
    },
  ],
} as const satisfies Journey;

export const soleOwnerCloud = {
  id: "delete-account.sole-owner-cloud",
  feature: "profile.delete-account",
  surface: "cloud-web",
  title: "On Cloud, the only owner of an organization with other members must delete it first",
  instance: "cloud",
  person: "signed-in",
  proves: ["profile.delete-account/sole-owner-blocks"],
  checkpoints: [
    {
      id: "blocked",
      behavior: "profile.delete-account/sole-owner-blocks",
      caption: "Delete account says to delete the organizations you are the only owner of first",
    },
  ],
} as const satisfies Journey;
