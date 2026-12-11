import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-sources",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "keeps-commits-through-api-and-git": {
      title: "keeps an app's commits through the API and Git clone and push",
      verifies: [
        "http cloud GET /api/organizations/:organization/apps/:app/git",
        "http cloud GET /api/organizations/:organization/apps/:app/history",
        "http cloud GET /api/organizations/:organization/apps/:app/source",
        "http cloud POST /api/organizations/:organization/apps/:app/commits",
        "http self-host GET /api/organizations/:organization/apps/:app/git",
        "http self-host GET /api/organizations/:organization/apps/:app/history",
        "http self-host GET /api/organizations/:organization/apps/:app/source",
        "http self-host POST /api/organizations/:organization/apps/:app/commits",
      ],
    },
  },
} as const satisfies TestFile;
