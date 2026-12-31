import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-sso-sessions",
  kind: "invariant",
  tests: {
    "stay-in-their-organization": {
      title:
        "a desktop window manages SSO connections of its own organization, and a browser session of each one the person administers",
      invariant: "sso-sessions-stay-in-their-organization",
    },
  },
} as const satisfies TestFile;
