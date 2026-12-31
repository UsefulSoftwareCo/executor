import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-long-lists",
  kind: "invariant",
  tests: {
    "every-agent-is-listed": {
      title:
        "on Cloud, a person with hundreds of connected agents sees every one that has access, in the same order each time, and can revoke it",
      invariant: "cloud-lists-every-connected-agent",
    },
    "every-saved-connection-is-listed": {
      title:
        "on Cloud, a person with 131 saved connections sees them all, oldest first, and deleting one ends all 130 agents connected through it",
      invariant: "cloud-lists-every-saved-connection",
    },
    "every-other-sign-in-ends": {
      title:
        "on Cloud, signing out everywhere else ends 751 other sign-ins in one request, and neither the current one nor anybody else's; a refused request ends none",
      invariant: "cloud-ends-every-other-sign-in",
    },
    "every-organization-and-invitation-is-listed": {
      title: "on Cloud, 621 organizations and 621 pending invitations are all listed",
      invariant: "cloud-lists-every-organization-and-invitation",
    },
    "every-sign-in-is-listed": {
      title: "on Cloud, all 622 live sign-ins are listed, newest first, beside 750 ended ones",
      invariant: "cloud-lists-every-sign-in",
    },
    "every-way-in-is-listed": {
      title: "on Cloud, more than a hundred passkeys, linked accounts and approvals are all listed",
      invariant: "cloud-lists-every-way-in",
    },
  },
} as const satisfies TestFile;
