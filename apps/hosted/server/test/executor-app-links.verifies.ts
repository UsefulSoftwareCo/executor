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
    "only-versions-executor-supplied-count": {
      title:
        "a version of the Executor app counts as the installed one only while it is the one Executor supplied last; a version activated since and another app's version do not count",
      invariant: "hosted-executor-app-supplied-version",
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
    "an-earlier-change-ends-automatic-links-once": {
      title:
        "a server whose Executor app someone changed earlier ends the automatic links and their keys at its next start, keeps the accounts people chose, and leaves later links alone",
      invariant: "hosted-earlier-changed-executor-app-ends-automatic-links-once",
    },
    "without-an-earlier-change-links-stay": {
      title:
        "a server keeps every automatic link when its Executor app was not changed, or when it cannot tell",
      invariant: "hosted-executor-app-links-stay-without-a-known-change",
    },
    "an-app-moved-elsewhere-counts-as-changed": {
      title:
        "an Executor app that differs from the supplied one only in its server address keeps its links when that is this server's address, and ends them when it is another",
      invariant: "hosted-executor-app-moved-elsewhere-is-changed",
    },
    "the-only-editor-stays-linked": {
      title:
        "a person who has the server to themselves keeps their automatic link, and on a server others joined everyone chooses",
      invariant: "hosted-only-executor-app-editor-stays-linked",
    },
    "links-wait-for-the-address-check": {
      title:
        "every automatic link stays at a start whose address check was skipped, failed or stopped halfway, and the next start whose check finished ends them",
      invariant: "hosted-earlier-executor-app-links-wait-for-its-address",
    },
    "earlier-links-end-together": {
      title:
        "when one automatic link of an earlier changed Executor app cannot end, none does, and the next start tries again",
      invariant: "hosted-earlier-executor-app-links-end-together",
    },
  },
} as const satisfies TestFile;
