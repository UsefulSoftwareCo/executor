import type { Feature } from "../../contracts/feature.ts";
import { reach, route } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "desktop.updates",
  title: "Updates",
  summary:
    "The desktop app checks for new versions, downloads them, and installs them when you restart.",
  reaches: [
    reach("desktop", ["Updates", "Check for updates…"]),
    reach("desktop", ["Updates", "Restart to update"]),
    reach("local-web", ["In the desktop app", "Sidebar notice", "Restart to update"], [route("/")]),
  ],
  behaviors: [
    {
      id: "up-to-date",
      outcome: "works",
      observed: "Check for updates… says Executor 2 is up to date when no newer version exists.",
      proof: "The version shown in the sidebar is unchanged.",
      surfaces: ["desktop"],
    },
    {
      id: "update-ready",
      outcome: "works",
      observed:
        "When an update has downloaded, Restart to update with its version appears in the menu and the dashboard.",
      proof: "After restarting, the sidebar shows the new version and the data is unchanged.",
    },
    {
      id: "update-fails",
      outcome: "fails",
      observed:
        "An update that cannot be completed says so, and that your installed version and data are unchanged.",
      proof: "The sidebar shows the previous version.",
      surfaces: ["desktop"],
    },
    {
      id: "manual-install-only",
      outcome: "refuses",
      observed:
        "Where updates cannot install themselves, the app says updates are installed from the download page.",
      proof: "No restart to update is offered.",
      surfaces: ["desktop"],
    },
  ],
};
