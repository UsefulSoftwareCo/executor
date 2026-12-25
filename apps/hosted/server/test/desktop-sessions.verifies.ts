import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-desktop-sessions",
  kind: "invariant",
  tests: {
    "stay-in-their-organization": {
      title: "a desktop window manages only the organization it was signed in to",
      invariant: "desktop-sessions-stay-in-their-organization",
    },
  },
} as const satisfies TestFile;
