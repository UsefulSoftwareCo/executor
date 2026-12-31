import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-quiet-call",
  kind: "invariant",
  tests: {
    "opens-before-its-result": {
      title:
        "a tool call that is quiet for five seconds opens an event stream and stays alive until its result, a faster one answers as JSON, and either is cancelled when its client leaves",
      invariant: "mcp-quiet-calls-open-in-time",
    },
    "a-broken-answer-ends-with-an-error": {
      title:
        "when answering breaks after the stream opened, every request in it gets an error that its work may have finished, and the failure is reported",
      invariant: "mcp-quiet-calls-end-with-an-answer",
    },
  },
} as const satisfies TestFile;
