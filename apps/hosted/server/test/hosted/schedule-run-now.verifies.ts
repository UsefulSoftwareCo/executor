import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-schedule-run-now",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "runs-app-schedule-by-name": {
      title:
        "running a schedule by name starts the caller's own schedule or the app-wide one, and only someone who manages the app can start the app-wide one",
      verifies: [
        "automation.schedules/api-run-now",
        "http cloud POST /api/organizations/:organization/apps/:app/schedules/:name/run",
        "http self-host POST /api/organizations/:organization/apps/:app/schedules/:name/run",
      ],
    },
  },
} as const satisfies TestFile;
