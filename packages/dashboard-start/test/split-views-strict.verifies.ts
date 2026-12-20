import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "dashboard-start-split-views-strict",
  kind: "invariant",
  tests: {
    "strict-mode-keeps-the-server-view": {
      title:
        "under StrictMode, where React replays a boundary's effects before its view's code loads, urgent page updates still leave the server's HTML of the view and what the person did to it in place",
      invariant: "split-views-survive-effect-replay",
    },
  },
} as const satisfies TestFile;
