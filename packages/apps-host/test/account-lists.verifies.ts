import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-account-lists",
  kind: "invariant",
  tests: {
    "reads-do-not-wait-for-the-link": {
      title:
        "while the app's dashboard link is still being read, a list of a member's accounts has already read the accounts and checked the member, and it answers with both once the link is read",
      invariant: "apps-host-account-list-reads-do-not-wait-for-the-link",
    },
    "a-failed-read-is-unavailable": {
      title:
        "a list whose link, accounts or member read fails, or whose link fails together with either of the others, answers that Executor could not read its saved data, never an empty list",
      invariant: "apps-host-account-list-failed-read-is-unavailable",
    },
    "a-departed-member-has-none": {
      title:
        "a list for a person who has left the organization is empty and still names the dashboard link, while a member linked to the same account gets it",
      invariant: "apps-host-account-list-empty-for-a-departed-member",
    },
  },
} as const satisfies TestFile;
