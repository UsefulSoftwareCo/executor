import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-connect-form",
  kind: "invariant",
  tests: {
    "credential-notes-follow-the-format": {
      title: "the connect form shows its notes on credentials only for apps of the earlier format",
      invariant: "connect-form-notes-follow-the-format",
    },
  },
} as const satisfies TestFile;
