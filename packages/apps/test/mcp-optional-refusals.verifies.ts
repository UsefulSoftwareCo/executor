import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-mcp-optional-refusals",
  kind: "invariant",
  tests: {
    "optional-405-not-failed": {
      title:
        "a server refusing the optional event stream GET and the session DELETE with 405 leaves every span of a successful discovery unfailed, each 405 recorded as the answer",
      invariant: "mcp-optional-refusals-not-failures",
    },
  },
} as const satisfies TestFile;
