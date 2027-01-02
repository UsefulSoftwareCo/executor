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
    "a-restarted-object-takes-the-delivery": {
      title:
        "a delivery that reached an app's object just as it ended goes to the fresh one at once, and never after it may have run",
      invariant: "cloud-deliveries-follow-a-restart",
    },
    "only-the-object-queue-refuses": {
      title:
        "the API server learns through the Worker that prepares a call that the app never got it, and an app cannot claim that",
      invariant: "cloud-refusals-pass-the-preparing-worker",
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
    "a-late-delivery-runs-once-more": {
      title:
        "a GitHub delivery turned away twice is answered 504 in time and sent to the app one last time",
      invariant: "cloud-late-deliveries-run-once",
    },
    "only-a-clear-github-refusal-is-tried-late": {
      title:
        "a delivery that may have reached the app, or that is not from GitHub, is never tried late",
      invariant: "cloud-late-deliveries-need-a-clear-refusal",
    },
    "a-delivery-outlives-its-sender": {
      title: "a delivery holds its request open until it is answered, however it ends",
      invariant: "cloud-deliveries-outlive-their-sender",
    },
    "held-deliveries-stay-bounded": {
      title:
        "a burst holds no more requests open than the limit, and a delivery past it is answered all the same",
      invariant: "cloud-held-deliveries-stay-bounded",
    },
    "a-delivery-cut-off-anywhere-keeps-no-place": {
      title: "a delivery that is cut off while it takes its place gives the place back",
      invariant: "cloud-held-deliveries-give-their-place-back",
    },
    "a-held-delivery-leaves-with-its-place": {
      title: "a delivery that is still running when its place ends is no longer held",
      invariant: "cloud-held-deliveries-leave-with-their-place",
    },
    "late-deliveries-stay-bounded": {
      title: "a burst holds no more late deliveries than the limit",
      invariant: "cloud-late-deliveries-stay-bounded",
    },
  },
} as const satisfies TestFile;
