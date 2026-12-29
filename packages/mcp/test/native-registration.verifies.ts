import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-native-registration",
  kind: "invariant",
  tests: {
    "a-stopped-list-registers-all-or-nothing": {
      title:
        "a tools list stopped at any step after reading an app's page tools leaves the server with all of that app's tools and pages or with none",
      invariant: "mcp-stopped-list-registers-all-or-nothing",
    },
  },
} as const satisfies TestFile;
