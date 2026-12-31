import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "utils-command-environment",
  kind: "invariant",
  tests: {
    "only-listed-variables-pass": {
      title:
        "on Linux, macOS and Windows a command gets the listed and allowed variables and the app's own, never an EXECUTOR_ variable of the server",
      invariant: "command-environment-holds-only-listed-variables",
    },
  },
} as const satisfies TestFile;
