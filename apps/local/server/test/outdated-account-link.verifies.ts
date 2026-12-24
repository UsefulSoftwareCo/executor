import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-outdated-account-link",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "calls-skip-outdated-accounts": {
      title:
        "after a provider changes, tool calls use the accounts that fit it and say so when none does",
      verifies: ["http local POST /v1/apps/deploy", "http local POST /v1/tools/call"],
    },
  },
} as const satisfies TestFile;
