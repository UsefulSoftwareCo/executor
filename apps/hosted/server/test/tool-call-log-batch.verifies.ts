import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-tool-call-log-batch",
  kind: "invariant",
  tests: {
    "writes-a-requests-calls-together": {
      title:
        "the calls a request logs while a write is under way go together in the next write, each written once",
      invariant: "hosted-tool-call-log-writes-calls-together",
    },
    "reports-dropped-writes": {
      title: "a tool call log write that fails or times out is an error span, log and count",
      invariant: "hosted-tool-call-log-reports-dropped-writes",
    },
  },
} as const satisfies TestFile;
