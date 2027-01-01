import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-served-apps",
  kind: "invariant",
  tests: {
    "a-limited-grant-reads-only-its-apps": {
      title:
        "an agent whose grant names one app is shown that app alone, and the app host is asked about no other",
      invariant: "local-mcp-lists-read-only-granted-apps",
    },
    "a-list-starts-from-the-granted-apps": {
      title:
        "a list on Local reads the granted apps first, then asks the app host only about those with no version in today's format",
      invariant: "local-mcp-lists-start-from-granted-apps",
    },
    "a-running-app-answers-what-it-declares": {
      title:
        "Local's API answers what a running new-format app declares, and says of an undeployed app that it is not deployed",
      invariant: "local-api-reads-new-format-apps",
    },
    "a-failed-read-is-not-called-undeployed": {
      title:
        "Local's API says that it could not read what an app declares when the app host could not be asked about it, not that the app is not deployed",
      invariant: "local-api-reads-fail-when-deployment-unread",
    },
  },
} as const satisfies TestFile;
