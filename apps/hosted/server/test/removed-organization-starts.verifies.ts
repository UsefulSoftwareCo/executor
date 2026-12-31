import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-removed-organization-starts",
  kind: "invariant",
  tests: {
    "only-removed-ones-wait": {
      title:
        "an app may start its own work unless its organization was removed, whether or not the app host knows its owner",
      invariant: "removed-organization-apps-start-nothing",
    },
  },
} as const satisfies TestFile;
