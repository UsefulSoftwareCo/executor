import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-worker-recovery",
  kind: "invariant",
  tests: {
    "event-delivery": {
      title:
        "event delivery runs its next pass after one that fails or dies, and stops when it is interrupted",
      invariant: "event-delivery-outlives-a-failed-pass",
    },
    "repeating-job": {
      title:
        "a repeating job runs its next pass after one that fails, dies or is interrupted on its own, and stops when it is interrupted",
      invariant: "repeating-job-outlives-a-failed-pass",
    },
    "webhook-sweep": {
      title:
        "the webhook sweep runs its next pass after one that fails or dies, and stops when its scope closes",
      invariant: "webhook-sweep-outlives-a-failed-pass",
    },
  },
} as const satisfies TestFile;
