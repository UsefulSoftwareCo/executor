import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-api-transcript",
  kind: "invariant",
  tests: {
    "hides-secrets-and-run-to-run-values": {
      title:
        "an API transcript never shows a credential, and shows the same text for the same exchange whatever its ids, times and listing order",
      invariant: "api-transcript-hides-secrets-and-run-to-run-values",
    },
  },
} as const satisfies TestFile;
