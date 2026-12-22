import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-approved-codes",
  kind: "invariant",
  tests: {
    "need-a-current-member": {
      title: "an approved authorization or device code is exchanged only for a current member",
      invariant: "hosted-approved-codes-need-membership",
    },
  },
} as const satisfies TestFile;
