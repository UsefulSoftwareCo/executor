import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-deployed-format",
  kind: "invariant",
  tests: {
    "each-deploy-has-its-own-format": {
      title:
        "deploys that run at the same time each name their own format, whatever the Executor app is called, also after an approval, and no other app's call names one",
      invariant: "mcp-only-the-executor-app-names-a-format",
    },
    "only-a-finished-deploy-names-a-format": {
      title: "a deploy that failed or was interrupted names no format",
      invariant: "mcp-only-a-finished-deploy-names-a-format",
    },
  },
} as const satisfies TestFile;
