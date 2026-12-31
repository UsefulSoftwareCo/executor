import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-stopped-helper",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "a-stopped-helper-is-named": {
      title:
        "when workerd ends before it is ready, every start command names it, its exit code, its last lines, the log and a next step, and shows no internal code",
      verifies: [
        "local.background-server/helper-stopped",
        "cli executor serve",
        "cli executor service start",
      ],
    },
  },
} as const satisfies TestFile;
