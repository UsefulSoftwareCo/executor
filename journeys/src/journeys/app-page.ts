import type { Journey } from "../contracts/journey.ts";

export const overview = {
  id: "app-page.overview",
  feature: "apps.app-page",
  surface: "local-web",
  title: "An app's Overview shows its accounts, tools and source, and links to them",
  instance: "local",
  proves: ["apps.app-page/overview"],
  checkpoints: [
    { id: "overview", behavior: "apps.app-page/overview", caption: "Overview of a deployed app" },
    { id: "tools", behavior: "apps.app-page/overview", caption: "View all opens the Tools tab" },
    {
      id: "source",
      behavior: "apps.app-page/overview",
      caption: "View files opens the Source tab",
    },
  ],
} as const satisfies Journey;

export const noVersion = {
  id: "app-page.no-version",
  feature: "apps.app-page",
  surface: "local-web",
  title: "An app that was never deployed says No version yet",
  instance: "local",
  proves: ["apps.app-page/no-version-yet"],
  checkpoints: [
    {
      id: "no-version",
      behavior: "apps.app-page/no-version-yet",
      caption: "An undeployed app says No version yet",
    },
  ],
} as const satisfies Journey;

export const unknown = {
  id: "app-page.unknown",
  feature: "apps.app-page",
  surface: "local-web",
  title: "Opening an app that does not exist says it was not found",
  instance: "local",
  proves: ["apps.app-page/unknown-app"],
  checkpoints: [
    {
      id: "not-found",
      behavior: "apps.app-page/unknown-app",
      caption: "An unknown app id shows that the app is not available",
    },
  ],
} as const satisfies Journey;
