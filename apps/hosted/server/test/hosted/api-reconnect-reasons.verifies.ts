import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-api-reconnect-reasons",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "only-what-hosted-can-return": {
      title: "the API document names only reasons to reconnect that an account there can have",
      verifies: ["http cloud GET /openapi.json", "http self-host GET /openapi.json"],
    },
  },
} as const satisfies TestFile;
