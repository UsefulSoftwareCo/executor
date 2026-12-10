import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-app-code",
  kind: "invariant",
  tests: {
    "no-subrequest-limit": {
      title:
        "the code the app host gives Worker Loader for an app sets no subrequest limit, whether or not a CPU limit is configured",
      invariant: "apps-host-app-code-no-subrequest-limit",
    },
    "cpu-limit-when-configured": {
      title:
        "the code the app host gives Worker Loader for an app carries the configured CPU limit, and no limits when none is configured",
      invariant: "apps-host-app-code-cpu-limit",
    },
  },
} as const satisfies TestFile;
