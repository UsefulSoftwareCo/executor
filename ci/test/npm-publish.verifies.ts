import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-npm-publish",
  kind: "invariant",
  tests: {
    "refused-after-sign-in": {
      title:
        "a publish npm refuses as not allowed after accepting the job's identity is sent once more with the stored token",
      invariant: "npm-publish-recovers-with-stored-token",
    },
    "unclear-answer-not-sent-again": {
      title:
        "a publish that times out, loses its connection or gets another error is never sent again, and is published when the registry holds it",
      invariant: "npm-publish-sends-an-unclear-publish-once",
    },
    "unclear-answer-needs-archive-and-tag": {
      title:
        "a publish with an unclear answer fails with npm's error unless the registry holds the same archive under the right tag",
      invariant: "npm-publish-trusts-only-its-own-archive-and-tag",
    },
  },
} as const satisfies TestFile;
