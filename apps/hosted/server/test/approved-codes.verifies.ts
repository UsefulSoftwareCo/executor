import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-approved-codes",
  kind: "invariant",
  tests: {
    "need-a-current-member": {
      title: "an approved authorization or device code is exchanged only for a current member",
      invariant: "hosted-approved-codes-need-membership",
    },
    "refresh-for-current-members": {
      title: "a connection is refreshed only for a current member",
      invariant: "hosted-refresh-needs-membership",
    },
  },
} as const satisfies TestFile;
