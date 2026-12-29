import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-mcp-skill-listing",
  kind: "invariant",
  tests: {
    "reads-its-apps-together": {
      title:
        "skills/list reads the caller's apps, versions, access and accounts as often for fifty apps as for one, and checks loaded apps again a few statements at a time",
      invariant: "mcp-skill-listing-reads-together",
    },
    "same-skills-as-one-by-one": {
      title:
        "skills/list gives each app the skills, or the refusal, that reading that app alone gives, for any mix of roles, groups, audiences, accounts and grants",
      invariant: "mcp-skill-listing-as-read-alone",
    },
    "access-lost-during-a-load-is-refused": {
      title:
        "an app the caller loses while its skills load is left out of skills/list, and the caller's other apps are listed",
      invariant: "mcp-skill-listing-checks-after-each-load",
    },
    "a-changed-account-is-not-used": {
      title:
        "a skills/list that is running when a linked account is replaced answers with the skills of the account linked now",
      invariant: "mcp-skill-listing-current-accounts",
    },
    "whatever-changes-as-read-now": {
      title:
        "whatever access and accounts change while skills/list runs, each app it shows is as it was after its skills loaded, no usable app is missing, and no app's code starts with an account replaced before",
      invariant: "mcp-skill-listing-as-read-now",
    },
    "a-lost-list-read-reads-each-app": {
      title:
        "when a read that skills/list makes once for every app fails or hangs, the list reads each app alone: every app is listed, and none that was withdrawn or relinked before its turn is shown as it was",
      invariant: "mcp-skill-listing-lost-read",
    },
    "a-read-lost-once-is-made-once-more": {
      title:
        "a read that skills/list makes once for every app and that fails or hangs once is made once more, and the list does not read each app alone",
      invariant: "mcp-skill-listing-lost-once",
    },
    "a-slow-database-empties-no-list": {
      title:
        "with every statement equally slow, a skills/list of one, three or eleven apps shows at least as many as it would show reading them one by one",
      invariant: "mcp-skill-listing-slow-database",
    },
    "a-replaced-key-starts-no-code": {
      title:
        "when an account's credentials are replaced while skills/list loads its first apps, the code of the apps after them runs with the new ones",
      invariant: "mcp-skill-listing-current-credentials",
    },
    "a-lost-check-leaves-out-one-app": {
      title:
        "a failed or hanging check that skills/list makes for several apps leaves out none of them, one that a single app needs leaves out that app, and no refused app is shown",
      invariant: "mcp-skill-listing-lost-check",
    },
    "a-lost-connection-starts-no-code": {
      title:
        "once a connection is revoked or limited, a running skills/list starts no more app code, before or after its answer, and adds kept skills for at most a second",
      invariant: "mcp-skill-listing-lost-connection",
    },
    "a-connection-check-ages-from-its-start": {
      title:
        "a slow check of the connection lets a running skills/list add kept skills for a second from when it was asked, not from when it was answered",
      invariant: "mcp-skill-listing-connection-check-age",
    },
    "lists-share-loads-when-access-cannot-be-read": {
      title:
        "overlapping skills/list requests load each app once and answer with every app while the read of access to every app fails or hangs",
      invariant: "mcp-skill-listing-shares-without-access",
    },
    "a-refused-app-costs-the-others-nothing": {
      title:
        "an app refused by a check that skills/list makes for several is read again alone, and the apps checked with it are neither read nor loaded again",
      invariant: "mcp-skill-listing-refuses-one",
    },
    "a-changed-selection-shares-no-older-load": {
      title:
        "a skills/list that starts after an account or the connection's permissions change never takes skills another list is still loading with the old ones",
      invariant: "mcp-skill-listing-shares-one-selection",
    },
    "slow-apps-delay-nobody": {
      title:
        "with slow apps, each of several overlapping skills/list requests answers within five seconds with every other app, and records how many were still loading",
      invariant: "mcp-skill-listing-slow-apps",
    },
    "a-burst-leaves-nothing-out": {
      title: "a burst of skills/list requests for an organization with 56 apps lists every app",
      invariant: "mcp-skill-listing-burst",
    },
  },
} as const satisfies TestFile;
