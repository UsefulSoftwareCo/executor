import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-webhook-overflow",
  kind: "invariant",
  tests: {
    "a-refused-delivery-is-saved-and-handled-once": {
      title:
        "a GitHub delivery a busy app turned away is saved, and the app gets it once, unchanged",
      invariant: "cloud-saved-deliveries-run-once",
    },
    "an-unclear-replay-never-runs-again": {
      title: "a saved delivery that may have reached the app is never sent again",
      invariant: "cloud-unclear-replays-run-once",
    },
    "a-busy-app-gets-saved-deliveries-slowly": {
      title: "saved deliveries reach the app a few at a time, and wait longer while it stays busy",
      invariant: "cloud-saved-deliveries-are-paced",
    },
    "saved-deliveries-stay-bounded": {
      title:
        "an app's saved deliveries stay within their limits, end after a day and leave nothing",
      invariant: "cloud-saved-deliveries-stay-bounded",
    },
    "only-a-refused-github-delivery-is-saved": {
      title: "a delivery that may have reached the app, or that is not from GitHub, is not saved",
      invariant: "cloud-only-refused-deliveries-are-saved",
    },
    "only-our-own-sealed-deliveries-are-replayed": {
      title:
        "saved deliveries are stored sealed, and a request we did not seal never reaches the app",
      invariant: "cloud-saved-deliveries-are-sealed",
    },
  },
} as const satisfies TestFile;
