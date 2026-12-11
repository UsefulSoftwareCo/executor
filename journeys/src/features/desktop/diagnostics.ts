import type { Feature } from "../../contracts/feature.ts";
import { reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "desktop.diagnostics",
  title: "Diagnostics",
  summary:
    "Open the folder of the desktop app's logs, or export them to a file to share when reporting a problem.",
  reaches: [
    reach("desktop", ["Help", "Show diagnostics folder"]),
    reach("desktop", ["Help", "Export diagnostics…"]),
  ],
  behaviors: [
    {
      id: "show-folder",
      outcome: "works",
      observed: "Show diagnostics folder opens the folder in the file manager.",
      proof: "The folder holds the app's recent logs.",
    },
    {
      id: "export",
      outcome: "works",
      observed: "Export diagnostics… saves the logs to a chosen file and offers Show in folder.",
      proof: "The saved file exists and holds the logs.",
    },
    {
      id: "export-fails",
      outcome: "fails",
      observed:
        "When the export cannot be written, the app says Executor could not export diagnostics.",
      proof: "No partial file is presented as a successful export.",
    },
  ],
};
