import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-router-account-input",
  kind: "surface",
  surfaces: ["mcp"],
  tests: {
    "app-tool-describes-the-account-to-choose": {
      title:
        "in the optimized tool mode, an app's own tool takes the account beside the operation, lists the linked accounts and shows each operation's own fields, a call built from it runs, an app without accounts is described as before, and a long list of operations never displaces how to use the tool",
      verifies: ["mcp call", "tools.find-and-call/app-tool-inputs"],
    },
    "app-tool-says-to-ask-which-account": {
      title:
        "in the optimized tool mode, an app's own tool with several linked accounts tells the agent to ask which one to use before changing anything when the request does not say, and to name the account it used, and an app with one linked account says neither",
      verifies: ["mcp call", "tools.find-and-call/app-tool-account-unclear"],
    },
    "app-tool-runs-with-one-account-or-not-at-all": {
      title:
        "in the optimized tool mode, an app's own tool also accepts the account inside the input, refuses a call that names two different accounts before anything runs, and leaves the input of an operation without accounts as it was given",
      verifies: ["mcp call", "tools.find-and-call/app-tool-two-accounts"],
    },
  },
} as const satisfies TestFile;
