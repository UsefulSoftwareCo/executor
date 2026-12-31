import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-packed-text",
  kind: "invariant",
  tests: {
    "comes-back-unchanged": {
      title: "every text the authoring Worker carries compressed comes back as it was packed",
      invariant: "packed-texts-come-back-unchanged",
    },
  },
} as const satisfies TestFile;
