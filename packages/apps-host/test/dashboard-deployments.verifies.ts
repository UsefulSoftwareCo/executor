import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-dashboard-deployments",
  kind: "invariant",
  tests: {
    "redeploy-shows-on-next-dashboard-read": {
      title:
        "a reused dashboard view shows new tools and schemas on the next request after a redeploy while keeping the same version within a request",
      invariant: "apps-host-dashboard-follows-redeploy",
    },
  },
} as const satisfies TestFile;
