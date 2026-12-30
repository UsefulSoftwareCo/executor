import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-auth-redirects",
  kind: "invariant",
  tests: {
    "stay-on-trusted-origins": {
      title: "an auth endpoint redirects within the host and refuses every other target",
      invariant: "hosted-auth-redirects-stay-on-trusted-origins",
    },
  },
} as const satisfies TestFile;
