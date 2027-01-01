import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-idle-apps",
  kind: "invariant",
  tests: {
    "stay-loaded-for-their-idle-time": {
      title:
        "a new-format app that is not called stays loaded for the configured idle time and is unloaded after it, whether or not it has used a database transaction or its records are read",
      invariant: "apps-host-idle-apps-stay-loaded-for-their-idle-time",
    },
    "longest-idle-unloads-first": {
      title:
        "with more new-format apps loaded than the configured number, the one idle longest is unloaded and the others stay loaded, and an app whose due work runs counts as one in use",
      invariant: "apps-host-longest-idle-app-unloads-first",
    },
  },
} as const satisfies TestFile;
