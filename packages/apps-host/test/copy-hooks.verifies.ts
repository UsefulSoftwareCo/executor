import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-copy-hooks",
  kind: "invariant",
  tests: {
    "hook-cut-off-at-the-hard-allowance-runs-again": {
      title:
        "an unlink hook whose copy passes the hard allowance while it runs is cut off when the copy is replaced within its drain time, reported with SubrequestBudget, and run again in full on the new copy",
      invariant: "apps-copy-hook-cut-off-runs-again",
    },
    "hook-failing-for-its-own-reason-is-not-run-again": {
      title:
        "an unlink hook that made its external call and then failed for its own reason is reported HookFailed, not SubrequestBudget, and is not run again; the probe its failure asks for shows the copy can still send",
      invariant: "apps-copy-hook-own-failure-not-run-again",
    },
    "unlink-failing-in-a-refused-copy-runs-again": {
      title:
        "an unlink hook that fails because the platform refuses its copy's requests, before the host's count says so, is reported SubrequestBudget once the challenge the host has the copy send right after the failure never arrives, and runs again in full on the new copy",
      invariant: "apps-copy-unlink-in-refused-copy-runs-again",
    },
    "hard-allowance-cuts-off-a-held-restart-hook": {
      title:
        "a copy whose unlink hook passes the hard allowance while a settings restart holds the app and waits on that hook is let go within its drain time of passing it, not when the restart stops waiting: the hook is cut off with SubrequestBudget and runs again in full on the new copy",
      invariant: "apps-copy-hard-deadline-from-crossing",
    },
  },
} as const satisfies TestFile;
