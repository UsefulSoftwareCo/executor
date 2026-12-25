import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-tool-call-prune",
  kind: "invariant",
  tests: {
    "deletes-only-expired-calls": {
      title:
        "clearing Local's old tool calls deletes every call past 30 days with its accounts, and no newer one",
      invariant: "local-tool-call-pruning-keeps-thirty-days",
    },
  },
} as const satisfies TestFile;
