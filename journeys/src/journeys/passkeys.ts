import type { Journey } from "../contracts/journey.ts";

export const promptCloud = {
  id: "passkeys.prompt-cloud",
  feature: "profile.passkeys",
  surface: "cloud-web",
  title: "On Cloud, someone who just signed up is offered a passkey and Not now continues",
  instance: "cloud",
  person: "none",
  proves: ["profile.passkeys/enrollment-prompt"],
  checkpoints: [
    {
      id: "offered",
      behavior: "profile.passkeys/enrollment-prompt",
      caption: "After signing up, Executor offers Create a passkey",
    },
    {
      id: "skipped",
      behavior: "profile.passkeys/enrollment-prompt",
      caption: "Not now continues without a passkey",
    },
  ],
} as const satisfies Journey;

export const refusedCloud = {
  id: "passkeys.refused-cloud",
  feature: "profile.passkeys",
  surface: "cloud-web",
  title:
    "On Cloud, a device that does not finish the passkey leaves the prompt saying it was not added",
  instance: "cloud",
  person: "none",
  proves: ["profile.passkeys/enrollment-fails"],
  checkpoints: [
    {
      id: "not-added",
      behavior: "profile.passkeys/enrollment-fails",
      caption: "The prompt says the passkey was not added, to try again or choose Not now",
    },
  ],
} as const satisfies Journey;

export const addCloud = {
  id: "passkeys.add-cloud",
  feature: "profile.passkeys",
  surface: "cloud-web",
  title: "On Cloud, Add passkey on Security saves a passkey from the device",
  instance: "cloud",
  person: "signed-in",
  proves: ["profile.passkeys/add-passkey"],
  checkpoints: [
    {
      id: "added",
      behavior: "profile.passkeys/add-passkey",
      caption: "The new passkey is listed",
    },
  ],
} as const satisfies Journey;
