import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-provisioning-trace",
  kind: "invariant",
  tests: {
    "waiting-is-not-a-failure": {
      title:
        "a manager's setup that waits for the team's is retried, and is no failure in the trace",
      invariant: "hosted-provisioning-waiting-is-no-failure",
    },
    "a-self-hosted-server-warns-only-of-failures": {
      title:
        "a self-hosted server's log warns of a setup step that failed, and not of one that waits",
      invariant: "hosted-provisioning-warns-only-of-failures",
    },
    "a-failure-says-its-kind": {
      title: "a setup step that fails is a failure in the trace, with its kind",
      invariant: "hosted-provisioning-failures-say-their-kind",
    },
    "a-shared-account-needs-no-key": {
      title:
        "a new manager is set up at once, and can use the Executor app, when it uses one shared account",
      invariant: "hosted-provisioning-shared-accounts-need-no-key",
    },
  },
} as const satisfies TestFile;
