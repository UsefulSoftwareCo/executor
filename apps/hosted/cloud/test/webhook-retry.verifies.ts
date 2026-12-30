import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-webhook-retry",
  kind: "invariant",
  tests: {
    "a-refused-delivery-runs-once": {
      title:
        "a GitHub delivery Cloudflare turned away is sent once more, and refused in time if that fails too",
      invariant: "cloud-turned-away-deliveries-wait-once",
    },
    "an-unclear-failure-never-runs-again": {
      title: "a delivery that may have reached the app is never sent again",
      invariant: "cloud-unclear-delivery-failures-run-once",
    },
    "a-burst-stays-within-the-waiting-room": {
      title: "a burst of refused deliveries holds no more than the limit",
      invariant: "cloud-waiting-deliveries-stay-bounded",
    },
    "only-github-waits": {
      title: "only deliveries from a sender that never sends again wait",
      invariant: "cloud-only-github-deliveries-wait",
    },
    "a-refusal-says-why": {
      title: "a delivery the app never received is answered 503 with the reason",
      invariant: "cloud-unreceived-deliveries-say-so",
    },
  },
} as const satisfies TestFile;
