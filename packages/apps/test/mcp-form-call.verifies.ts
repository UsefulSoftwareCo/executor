import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-mcp-form-call",
  kind: "invariant",
  tests: {
    "asks-and-sends-the-answer": {
      title:
        "a call refused for want of form support is made again over MCP 2026-07-28, each form it returns is shown, and the answer goes back with the server's state",
      invariant: "mcp-form-call-asks-the-person",
    },
    "no-forms-no-second-call": {
      title:
        "a call refused for want of form support is not made again when the caller cannot show forms",
      invariant: "mcp-form-call-needs-forms",
    },
  },
} as const satisfies TestFile;
