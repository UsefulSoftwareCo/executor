import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-sources",
  kind: "surface",
  surfaces: ["cloud-api", "self-host-api"],
  tests: {
    "exact-source-beside-formatted": {
      title:
        "a search for an app's source tells the call that returns the exact deployed text apart from the two that format it and the one that returns the saved files, and each returns what it says",
      verifies: [
        "http cloud GET /api/organizations/:organization/apps/:app/source",
        "http cloud GET /api/organizations/:organization/apps/:app/source/display",
        "http cloud GET /api/organizations/:organization/apps/:app/versions/:version/display/file",
        "http self-host GET /api/organizations/:organization/apps/:app/source",
        "http self-host GET /api/organizations/:organization/apps/:app/source/display",
        "http self-host GET /api/organizations/:organization/apps/:app/versions/:version/display/file",
      ],
    },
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
