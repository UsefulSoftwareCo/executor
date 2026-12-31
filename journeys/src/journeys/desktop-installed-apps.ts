import type { Journey } from "../contracts/journey.ts";

export const badLink = {
  id: "desktop-installed-apps.bad-link",
  feature: "desktop.installed-apps",
  surface: "desktop",
  title: "A link that is not an install link is refused, whether or not the app is running",
  instance: "desktop",
  proves: ["desktop.installed-apps/bad-link-refused"],
  checkpoints: [
    {
      id: "refused-at-start",
      behavior: "desktop.installed-apps/bad-link-refused",
      caption: "Opening the app with the link says Executor can't use it",
    },
    {
      id: "refused-running",
      behavior: "desktop.installed-apps/bad-link-refused",
      caption: "Handing the link to the running app says Executor can't use it",
    },
  ],
} as const satisfies Journey;
