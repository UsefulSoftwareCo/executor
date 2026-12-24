import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-app-host-format",
  kind: "invariant",
  tests: {
    "follows-the-setting": {
      title: "self-host app addresses follow EXECUTOR_APP_UI_HOST_FORMAT and refuse other values",
      invariant: "self-host-app-host-format-setting",
    },
  },
} as const satisfies TestFile;
