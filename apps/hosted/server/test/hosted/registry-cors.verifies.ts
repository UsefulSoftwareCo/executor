import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-registry-cors",
  kind: "surface",
  surfaces: ["cloud-api"],
  tests: {
    "public-reads-allow-other-origins": {
      title:
        "the public registry's reads answer a page on another origin, as the website's app directory reads them from the API's own origin",
      verifies: [
        "http cloud GET /api/registry/apps",
        "http cloud GET /api/registry/source",
        "http cloud GET /api/registry/file",
        "http cloud OPTIONS /api/registry/*",
      ],
    },
  },
} as const satisfies TestFile;
