import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-browser-hosts",
  kind: "invariant",
  tests: {
    agreement: {
      title: "deploy accepts a site host exactly when the managed browser does",
      invariant: "deployed-site-hosts-are-ones-the-browser-accepts",
    },
  },
} as const satisfies TestFile;
