import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-single-membership",
  kind: "invariant",
  tests: {
    "one-per-person": {
      title: "accepting several invitations gives one membership, and removal ends it",
      invariant: "one-membership-per-person",
    },
    "removal-ends-every-membership": {
      title: "removing a person ends every membership they hold in the organization",
      invariant: "removal-ends-every-membership",
    },
  },
} as const satisfies TestFile;
