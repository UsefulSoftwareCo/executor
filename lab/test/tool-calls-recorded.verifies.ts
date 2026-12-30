import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-tool-calls-recorded",
  kind: "invariant",
  tests: {
    "waits-until-listed": {
      title:
        "the wait for recorded tool calls returns only once the log lists exactly the expected statuses, and at its limit fails naming what the log listed",
      invariant: "tool-calls-recorded-waits-until-listed",
    },
  },
} as const satisfies TestFile;
