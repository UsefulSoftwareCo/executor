import type { Feature } from "../../contracts/feature.ts";
import { reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "desktop.run-locally",
  title: "Run locally",
  summary:
    "The desktop app runs Executor on this computer, with its own background server, and shows the local dashboard in its window.",
  reaches: [
    reach("desktop", ["Open the Executor app"]),
    reach("desktop", ["Account menu", "Add account", "Run locally"]),
  ],
  behaviors: [
    {
      id: "starts-local-server",
      outcome: "works",
      observed: "Opening the app starts the local server and shows the local dashboard.",
      proof: "The window shows the Apps page, and File › Open in browser opens the same dashboard.",
    },
    {
      id: "keeps-data-on-update",
      outcome: "works",
      observed: "Data from an earlier version is carried over when the app starts.",
      proof: "Apps and accounts from before the update are listed.",
    },
    {
      id: "data-in-use",
      outcome: "fails",
      observed:
        "When another Executor process uses the data directory, the app says to quit it and try again, and that your data has not been changed.",
      proof: "No data is moved or replaced.",
    },
    {
      id: "keychain-denied",
      outcome: "fails",
      observed:
        "When access to the system keychain is denied, the app says to restart and choose Allow, and that your data has not been changed.",
      proof: "After allowing access, the dashboard loads with the same data.",
    },
    {
      id: "windows-runtime-missing",
      outcome: "fails",
      observed:
        "On a Windows PC without Microsoft's Visual C++ runtime, the app says so and offers Microsoft's download page.",
      proof: "After installing the runtime from that page, Restart opens the dashboard.",
    },
  ],
};
