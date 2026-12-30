import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-sessionless",
  kind: "invariant",
  tests: {
    "roots-without-session": {
      title:
        "repeated roots notifications missing a required session get the transport's refusal without a session object fetch",
      invariant: "cloud-mcp-roots-without-session",
    },
  },
} as const satisfies TestFile;
