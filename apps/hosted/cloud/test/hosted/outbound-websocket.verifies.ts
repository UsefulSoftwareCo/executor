import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-outbound-websocket",
  kind: "surface",
  surfaces: ["cloud-api"],
  tests: {
    "upgrades-and-http": {
      title:
        "a Cloud app exchanges messages over WebSockets with and without an account, reads the headers of an accepted upgrade up to the limit for sign-in challenges, and reads ordinary and bodyless HTTP replies",
      verifies: ["tools.find-and-call/outbound-websocket"],
    },
  },
} as const satisfies TestFile;
