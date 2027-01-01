import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-deployed-format",
  kind: "invariant",
  tests: {
    "a-new-format-deploy-names-its-format": {
      title:
        "a new app and a new version built with apps 2 are both answered as v2, and a copy of the app names no format",
      invariant: "apps-host-deploy-names-the-new-format",
    },
  },
} as const satisfies TestFile;
