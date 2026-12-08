import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-host-fetch",
  kind: "invariant",
  tests: {
    "calls-go-through-the-host": {
      title:
        "a call into an app is sent with the app host's fetch, even in a runtime that already built Effect's fetch client with another fetch",
      invariant: "apps-host-calls-through-host-fetch",
    },
  },
} as const satisfies TestFile;
