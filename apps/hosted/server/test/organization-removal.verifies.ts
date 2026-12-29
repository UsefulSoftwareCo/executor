import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-organization-removal",
  kind: "invariant",
  tests: {
    "webhooks-removed-by-hand-count-as-finished": {
      title:
        "removing an organization finishes whichever of its webhooks have to be removed by hand, and its preview counts every webhook that is not stopped",
      invariant: "organization-removal-finishes-with-webhooks-removed-by-hand",
    },
  },
} as const satisfies TestFile;
