import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-webhook-path",
  kind: "invariant",
  tests: {
    "deliveries-are-prepared-elsewhere": {
      title:
        "a webhook delivery is prepared outside the app's object, and every other call goes to the object first",
      invariant: "cloud-webhook-delivery-prepared-in-worker",
    },
    "only-the-size-is-recorded": {
      title: "the trace of a webhook delivery says how many bytes arrived and nothing they said",
      invariant: "cloud-webhook-delivery-size-recorded",
    },
  },
} as const satisfies TestFile;
