import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-context",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "api-key-identity": {
      title: "returns the identity belonging to the presented API key",
      verifies: [
        "http cloud GET /api/context/identity",
        "http self-host GET /api/context/identity",
      ],
    },
  },
} satisfies TestFile;
