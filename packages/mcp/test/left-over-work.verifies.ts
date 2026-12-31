import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-left-over-work",
  kind: "invariant",
  tests: {
    "holds-back-no-answer": {
      title:
        "a call or a program that asks for approval, and then its result, are answered while the calls it made still have work to finish",
      invariant: "mcp-left-over-work-holds-back-no-answer",
    },
  },
} as const satisfies TestFile;
