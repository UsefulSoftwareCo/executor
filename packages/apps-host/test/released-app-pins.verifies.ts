import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-released-app-pins",
  kind: "invariant",
  tests: {
    "deployed-pins-still-build": {
      title:
        "an app source that pins apps 2.0.0-next.4 with effect 4.1.6, as every deployed new-format app does, passes the build's framework checks against the apps release this host ships",
      invariant: "apps-host-builds-deployed-app-pins",
    },
  },
} as const satisfies TestFile;
