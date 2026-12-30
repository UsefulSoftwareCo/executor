import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-router-account-input",
  kind: "surface",
  surfaces: ["mcp"],
  tests: {
    "app-tool-describes-the-account-to-choose": {
      title:
        "in the optimized tool mode, an app's own tool says which of its operations take an account, lists the linked accounts and shows each operation's fields inside that shape, a call built from it runs, an app without accounts is described as before, and a long list of operations never displaces how to use the tool",
      verifies: ["mcp call", "tools.find-and-call/app-tool-inputs"],
    },
  },
} as const satisfies TestFile;
