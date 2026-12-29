import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-tool-call-prune",
  kind: "invariant",
  tests: {
    "deletes-only-expired-calls": {
      title:
        "clearing old tool calls deletes every call past 30 days with its accounts, and no newer one",
      invariant: "tool-call-pruning-keeps-thirty-days",
    },
    "lets-requests-run": {
      title:
        "clearing old tool calls lets other requests run after each small batch and reads no more calls than it needs",
      invariant: "tool-call-pruning-lets-requests-run",
    },
  },
} as const satisfies TestFile;
