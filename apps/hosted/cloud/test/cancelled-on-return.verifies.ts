import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-cancelled-on-return",
  kind: "invariant",
  tests: {
    "a-return-during-a-cancellation-is-reported": {
      title:
        "an organization that returns while its plans are being cancelled is reported once, by its ID and its billing customer's",
      invariant: "a-return-during-a-cancellation-is-reported",
    },
  },
} as const satisfies TestFile;
