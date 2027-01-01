import type { Journey } from "../contracts/journey.ts";

export const showFolder = {
  id: "desktop-diagnostics.show-folder",
  feature: "desktop.diagnostics",
  surface: "desktop",
  title: "Show diagnostics folder opens the folder that holds the app's logs",
  instance: "desktop",
  proves: ["desktop.diagnostics/show-folder"],
  checkpoints: [
    {
      id: "help-menu",
      behavior: "desktop.diagnostics/show-folder",
      caption: "The Help menu offers Show diagnostics folder",
    },
  ],
} as const satisfies Journey;

export const exportFails = {
  id: "desktop-diagnostics.export-fails",
  feature: "desktop.diagnostics",
  surface: "desktop",
  title: "An export that cannot be written says so and presents no file",
  instance: "desktop",
  proves: ["desktop.diagnostics/export-fails"],
  checkpoints: [
    {
      id: "failed",
      behavior: "desktop.diagnostics/export-fails",
      caption: "Executor says it could not export diagnostics",
    },
  ],
} as const satisfies Journey;
