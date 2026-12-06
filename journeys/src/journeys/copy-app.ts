import type { Journey } from "../contracts/journey.ts";

export const web = {
  id: "copy-app.web",
  feature: "apps.copy-app",
  surface: "local-web",
  title: "Make a copy creates a new app with the same source and no linked accounts",
  instance: "local",
  proves: ["apps.copy-app/copy"],
  checkpoints: [
    { id: "copied", behavior: "apps.copy-app/copy", caption: "The copy opens on its source" },
    {
      id: "settings",
      behavior: "apps.copy-app/copy",
      caption: "The copy's settings say where it was copied from",
    },
  ],
} as const satisfies Journey;

export const webHistory = {
  id: "copy-app.web-history",
  feature: "apps.copy-app",
  surface: "local-web",
  title: "A commit saved in a copy does not change the original's history",
  instance: "local",
  proves: ["apps.copy-app/independent-history"],
  checkpoints: [
    {
      id: "original",
      behavior: "apps.copy-app/independent-history",
      caption: "The original's history has only its own commits",
    },
  ],
} as const satisfies Journey;

export const cli = {
  id: "copy-app.cli",
  feature: "apps.copy-app",
  surface: "cli",
  title: "executor apps copy makes an independent app with the same source",
  instance: "local",
  proves: ["apps.copy-app/copy", "apps.copy-app/independent-history"],
  checkpoints: [],
} as const satisfies Journey;
