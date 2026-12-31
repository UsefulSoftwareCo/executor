import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ui-webhook-titles",
  kind: "invariant",
  tests: {
    "distinguishes-accounts": {
      title: "webhook configuration titles distinguish accounts with the same label",
      invariant: "webhook-configuration-titles",
    },
  },
} as const satisfies TestFile;
