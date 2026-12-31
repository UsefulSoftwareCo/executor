import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-json-copy",
  kind: "invariant",
  tests: {
    "matches-json-round-trip": {
      title:
        "a tool input's copy is what writing it as JSON and reading it back gives, for any value, and shares no object with the original",
      invariant: "sdk-tool-input-copy-is-json",
    },
  },
} as const satisfies TestFile;
