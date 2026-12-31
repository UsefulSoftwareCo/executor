import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-cli-start",
  kind: "invariant",
  tests: {
    "server-and-engine-load-on-demand": {
      title:
        "the CLI bundle reads the server and the SDK's engine only for the commands that use them, and one that would read them at the start is refused",
      invariant: "release-cli-reads-only-what-a-command-needs",
    },
  },
} as const satisfies TestFile;
