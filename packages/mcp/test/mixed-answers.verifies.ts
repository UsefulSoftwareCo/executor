import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-mixed-answers",
  kind: "invariant",
  tests: {
    "fit-the-session": {
      title:
        "answers of 2 to 29 MB, files among them, from a tool whose answers were mostly small fit in a session's memory together, and all arrive",
      invariant: "mcp-mixed-answers-fit-the-session",
    },
  },
} as const satisfies TestFile;
