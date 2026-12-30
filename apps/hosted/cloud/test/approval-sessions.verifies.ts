import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-approval-sessions",
  kind: "invariant",
  tests: {
    "answers-only-for-the-person": {
      title: "an approval lookup answers only for the person signed in to their own session",
      invariant: "cloud-approvals-need-own-session",
    },
  },
} as const satisfies TestFile;
