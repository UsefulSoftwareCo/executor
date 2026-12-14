import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-webhook-response-headers",
  kind: "invariant",
  tests: {
    "asana-hook-secret": {
      title: "The webhook callback answers with the X-Hook-Secret the app's handler returned",
      invariant: "webhook-callback-returns-handshake-headers",
    },
  },
} as const satisfies TestFile;
