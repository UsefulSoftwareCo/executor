import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-http-recorder",
  kind: "invariant",
  tests: {
    "events-pass-as-they-arrive": {
      title:
        "each event of an event stream reaches the client before the server sends the next, and a client that leaves mid-stream ends the server's side of it",
      invariant: "http-recorder-events-pass-as-they-arrive",
    },
  },
} as const satisfies TestFile;
