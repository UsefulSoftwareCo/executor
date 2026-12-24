import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-schedule-run-now",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "runs-app-schedule-by-name": {
      title: "running a schedule by name starts the user's own schedule or the app-wide one",
      verifies: ["http local POST /dashboard/api/apps/:app/schedules/:name/run"],
    },
  },
} as const satisfies TestFile;
