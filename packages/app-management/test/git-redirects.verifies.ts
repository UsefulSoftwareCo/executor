import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cli-git-redirects",
  kind: "invariant",
  tests: {
    "git-headers-stop-at-redirects": {
      title: "reading and pushing source through a redirecting Git remote sends nothing elsewhere",
      invariant: "cli-git-headers-stay-on-remote",
    },
  },
} as const satisfies TestFile;
