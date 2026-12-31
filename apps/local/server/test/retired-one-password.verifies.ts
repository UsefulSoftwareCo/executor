import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-retired-one-password",
  kind: "surface",
  surfaces: ["mcp", "local-api"],
  tests: {
    "says-to-enter-the-key-again": {
      title:
        "with an account saved by beta 123 as a pointer to 1Password, Executor starts, another account works, a tool call, the tool search, a workflow and the account say what to do, and its schedule waits, until its key is entered again",
      verifies: ["accounts.manage-account/used-one-password"],
    },
  },
} as const satisfies TestFile;
