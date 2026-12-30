import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-executor-app-links",
  kind: "invariant",
  tests: {
    "a-changed-version-starts-with-chosen-accounts": {
      title:
        "when someone activates another version of the Executor app an organization started with, the accounts people chose and that person's own stay linked, and nobody gets one linked automatically while it runs",
      invariant: "hosted-changed-executor-app-uses-chosen-accounts",
    },
    "updates-keep-every-link": {
      title:
        "a version of the Executor app that Executor supplies keeps everybody's account linked",
      invariant: "hosted-executor-app-updates-keep-links",
    },
    "an-account-of-another-app-keeps-its-key": {
      title:
        "an account its person also linked to another app keeps its key when the Executor app stops using it",
      invariant: "hosted-executor-app-links-leave-other-apps-alone",
    },
    "links-and-version-change-together": {
      title:
        "when the links cannot be updated, the Executor app keeps running the version it had, with every account still linked",
      invariant: "hosted-executor-app-version-and-links-change-together",
    },
  },
} as const satisfies TestFile;
