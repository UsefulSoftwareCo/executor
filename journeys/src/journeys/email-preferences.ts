import type { Journey } from "../contracts/journey.ts";

export const invalidCloud = {
  id: "email-preferences.invalid-cloud",
  feature: "profile.email-preferences",
  surface: "cloud-web",
  title: "On Cloud, an unsubscribe link that Executor did not sign is not valid",
  instance: "cloud",
  person: "signed-in",
  proves: ["profile.email-preferences/invalid-link"],
  checkpoints: [
    {
      id: "offered",
      behavior: "profile.email-preferences/invalid-link",
      caption: "A well-formed link offers Unsubscribe",
    },
    {
      id: "invalid",
      behavior: "profile.email-preferences/invalid-link",
      caption: "Executor refuses it: This link is not valid, and how to get help",
    },
  ],
} as const satisfies Journey;
