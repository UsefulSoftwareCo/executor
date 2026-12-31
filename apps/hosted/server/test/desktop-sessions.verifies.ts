import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-desktop-sessions",
  kind: "invariant",
  tests: {
    "stay-in-their-organization": {
      title: "a desktop window manages only the organization it was signed in to",
      invariant: "desktop-sessions-stay-in-their-organization",
    },
    "grant-only-their-organization": {
      title:
        "a desktop window creates organization tokens and approves agents and devices for its own organization, and a browser session does for each of the person's",
      invariant: "desktop-sessions-grant-only-their-organization",
    },
  },
} as const satisfies TestFile;
