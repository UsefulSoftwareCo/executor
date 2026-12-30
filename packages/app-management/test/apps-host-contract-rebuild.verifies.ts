import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-management-apps-host-contract-rebuild",
  kind: "invariant",
  tests: {
    "contract-rebuild-report-deploys-nothing": {
      title:
        "the apps host contract rebuild data step reports an app whose active build speaks contract 1, or names no contract, as rebuild, an app already on contract 2 as current and an app whose active source Executor no longer keeps as source-missing, and deploys nothing",
      invariant: "apps-host-contract-rebuild-report-only",
    },
    "contract-rebuild-applies-once-from-kept-source": {
      title:
        "applied, the apps host contract rebuild data step rebuilds only apps within its scope whose active build speaks a contract before 2, each from its active version's kept source, leaves an app already on contract 2 on its deployment, and a later run in a new scope rebuilds nothing",
      invariant: "apps-host-contract-rebuild-applied-once",
    },
  },
} as const satisfies TestFile;
