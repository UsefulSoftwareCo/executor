import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-organization-removal-restarts",
  kind: "invariant",
  tests: {
    "only-failed-restartable-removals": {
      title:
        "the daily job restarts only a removal whose run failed over an hour ago and that began as a restartable one or is held, and never one that began before",
      invariant: "organization-removal-restarts-only-what-began-restartable",
    },
  },
} as const satisfies TestFile;
