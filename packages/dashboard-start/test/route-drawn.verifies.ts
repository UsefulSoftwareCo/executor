import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-start-route-drawn",
  kind: "invariant",
  tests: {
    "marks-each-route-once": {
      title:
        "however many routers are made over one route tree, each route's views are wrapped with the drawn marker exactly once",
      invariant: "route-drawn-marker-installed-once",
    },
    "concurrent-documents-complete": {
      title:
        "documents rendered at once over route trees with the same route ids each complete with the HTML they have alone",
      invariant: "route-drawn-marker-holds-no-request-state",
    },
  },
} as const satisfies TestFile;
