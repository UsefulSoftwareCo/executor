import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-dashboard-deployments",
  kind: "invariant",
  tests: {
    "redeploy-shows-on-next-dashboard-read": {
      title:
        "a dashboard view built once, as the local server builds it at startup, lists the tools of an app's new deployment on the first read after the app is redeployed",
      invariant: "apps-host-dashboard-follows-redeploy",
    },
  },
} as const satisfies TestFile;
