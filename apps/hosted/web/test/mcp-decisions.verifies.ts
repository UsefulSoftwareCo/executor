import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-mcp-decisions",
  kind: "invariant",
  tests: {
    "browser-origin": {
      title:
        "OAuth and device decisions send only the referring origin and distinguish browser refusals from lost membership",
      invariant: "hosted-mcp-browser-origin",
    },
  },
} as const satisfies TestFile;
