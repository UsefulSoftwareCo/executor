import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-missing-account",
  kind: "surface",
  surfaces: ["mcp"],
  tests: {
    "names-the-account-to-link": {
      title:
        "search, describe, call and a program say that an app accepting several accounts needs one, and which, until an account is linked, while a search still finds the other apps' tools",
      verifies: ["mcp search", "mcp describe", "mcp call", "tools.find-and-call/unavailable-app"],
    },
  },
} as const satisfies TestFile;
