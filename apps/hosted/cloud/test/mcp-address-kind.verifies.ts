import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-mcp-address-kind",
  kind: "invariant",
  tests: {
    "recorded-without-a-name": {
      title:
        "a request records how the connection in its URL relates to its sign-in, and nothing at the plain URL",
      invariant: "mcp-request-records-its-address-kind",
    },
  },
} as const satisfies TestFile;
