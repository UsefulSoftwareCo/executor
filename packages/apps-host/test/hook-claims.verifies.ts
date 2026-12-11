import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-hook-claims",
  kind: "invariant",
  tests: {
    "hook-deadline-within-claim": {
      title:
        "an unlink hook that does not answer is cut off by the app host within what the event store said was left of its claim, less the time kept back to record the result, and its result is recorded with that claim before the claim runs out",
      invariant: "apps-host-hook-deadline-within-claim",
    },
    "short-claim-released-without-hook": {
      title:
        "when too little of an unlink's claim is left to run its hook and record the result, the app host does not run the hook, records no result, and releases the claim it was given",
      invariant: "apps-host-short-claim-released",
    },
    "claim-released-when-restarted-before-the-hook": {
      title:
        "a delivery whose app is restarted for new settings after its event was claimed and before its hook ran does not run the hook or record a result: the app host releases its claim, trying again when the event store cannot answer at first",
      invariant: "apps-host-unreached-claim-released",
    },
  },
} as const satisfies TestFile;
