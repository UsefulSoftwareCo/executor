import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-host-fetch",
  kind: "invariant",
  tests: {
    "listings-go-through-the-host": {
      title:
        "the control plane lists an app's tools through the app host's fetch, even where the surrounding runtime provides another fetch or a fetch client built with one",
      invariant: "apps-host-lists-through-host-fetch",
    },
    "calls-go-through-the-host": {
      title:
        "the control plane sends a tool call into an app through the app host's fetch, even where the surrounding runtime provides another fetch or a fetch client built with one",
      invariant: "apps-host-calls-through-host-fetch",
    },
  },
} as const satisfies TestFile;
