import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-app-page",
  kind: "invariant",
  tests: {
    "tabs-follow-the-record": {
      title: "an app's page shows only tabs the app has, from the moment any read names the app",
      invariant: "app-page-tabs-follow-the-app-record",
    },
    "page-actions-keep-room": {
      title: "Open app keeps its room while a new-format app's page address is looked up",
      invariant: "app-page-actions-keep-room",
    },
  },
} as const satisfies TestFile;
