import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-account-input-types",
  kind: "surface",
  surfaces: ["mcp"],
  tests: {
    "each-account-shows-its-own-types": {
      title:
        "when an app's accounts define a tool's input differently, search and describe show each account's own fields instead of unknown",
      verifies: ["tools.find-and-call/account-input-types"],
    },
  },
} as const satisfies TestFile;
