import type { Feature } from "../../contracts/feature.ts";
import { reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "desktop.reset-data",
  title: "Reset Executor data",
  summary: "Start over with fresh local data, keeping a backup of the previous data.",
  reaches: [reach("desktop", ["Help", "Reset Executor data…", "Reset and back up"])],
  behaviors: [
    {
      id: "reset",
      outcome: "works",
      observed:
        "Reset and back up restarts with fresh data and says your previous data has been backed up.",
      proof:
        "The dashboard has no apps or accounts, and the backup folder holds the previous data.",
    },
    {
      id: "cancel",
      outcome: "works",
      observed: "Cancelling the confirmation leaves everything as it was.",
      proof: "The apps and accounts are still listed.",
    },
    {
      id: "reset-fails",
      outcome: "fails",
      observed:
        "When the data cannot be moved, the app says it could not reset its data and left it in place.",
      proof: "The apps and accounts are still listed.",
    },
  ],
};
