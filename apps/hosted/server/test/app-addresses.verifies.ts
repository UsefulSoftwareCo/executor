import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-addresses",
  kind: "invariant",
  tests: {
    "round-trip-in-each-format": {
      title: "an app page's address reads back as its own app and organization in either format",
      invariant: "hosted-app-addresses-round-trip",
    },
  },
} as const satisfies TestFile;
