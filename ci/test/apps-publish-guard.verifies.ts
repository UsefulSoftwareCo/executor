import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-apps-publish-guard",
  kind: "invariant",
  tests: {
    "a-publish-by-hand-is-refused": {
      title:
        "npm outside GitHub Actions is refused with the way to publish, for npm's own registry, named or not, for an address that only looks local and when a scope or a second setting could choose another registry; a GitHub Actions job and a rehearsal against 127.0.0.1 pass",
      invariant: "apps-published-only-by-the-release-workflow",
    },
  },
} as const satisfies TestFile;
