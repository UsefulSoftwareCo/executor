import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-program-values",
  kind: "invariant",
  tests: {
    "stay-near-their-text": {
      title: "a program that holds many results holds less than 2.6 times their JSON text",
      invariant: "mcp-program-values-stay-near-their-text",
    },
  },
} as const satisfies TestFile;
