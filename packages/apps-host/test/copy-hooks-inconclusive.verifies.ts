import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-copy-hooks-inconclusive",
  kind: "invariant",
  tests: {
    "inconclusive-probe-unlink-not-run-again": {
      title:
        "an unlink hook that fails for its own reason, whose copy then does not answer the probe, is reported HookFailed saying the refusal could not be confirmed, not SubrequestBudget, and is not run again",
      invariant: "apps-copy-inconclusive-unlink-not-run-again",
    },
    "unlink-in-probe-cooldown-not-probed-again": {
      title:
        "an unlink hook that fails within the probe interval of the copy's last probe does not probe the copy again: it is reported HookFailed saying the refusal could not be confirmed, and the copy has been probed once",
      invariant: "apps-copy-hook-probe-respects-cooldown",
    },
  },
} as const satisfies TestFile;
