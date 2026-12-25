import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-browser-relay",
  kind: "invariant",
  tests: {
    identity: {
      title:
        "the relay sends the browser only the identity headers the host set, whatever the app sent",
      invariant: "managed-browser-identity-is-set-by-the-host",
    },
    destination: {
      title: "the relay reaches the browser only for a POST to the managed endpoint",
      invariant: "managed-browser-relay-takes-only-its-endpoint",
    },
  },
} as const satisfies TestFile;
