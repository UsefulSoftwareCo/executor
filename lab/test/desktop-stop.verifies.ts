import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-desktop-stop",
  kind: "invariant",
  tests: {
    "a-stop-ends-within-its-limit": {
      title:
        "stopping the desktop app ends within its limit on the process exiting, and a process that never exits is killed and reported, never waited for",
      invariant: "desktop-stop-ends-within-its-limit",
    },
    "uncaught-errors-are-named": {
      title: "every uncaught error the desktop app logs is found in its output and named",
      invariant: "desktop-uncaught-errors-are-named",
    },
  },
} as const satisfies TestFile;
