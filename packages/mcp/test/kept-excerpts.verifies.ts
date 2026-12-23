import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-kept-excerpts",
  kind: "invariant",
  tests: {
    "let-the-text-go": {
      title:
        "a program that keeps a short excerpt of each large text it reads does not hold the texts",
      invariant: "mcp-excerpts-do-not-hold-their-text",
    },
  },
} as const satisfies TestFile;
