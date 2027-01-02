import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-management-deployed-format",
  kind: "invariant",
  tests: {
    "an-install-names-its-format": {
      title:
        "installing a catalog app answers which app format was built, and a copy of an app or a later read does not",
      invariant: "only-a-deploy-or-install-names-a-format",
    },
  },
} as const satisfies TestFile;
