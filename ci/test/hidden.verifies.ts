import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-hidden",
  kind: "invariant",
  tests: {
    "a-shortened-answer-holds-no-part-of-one": {
      title:
        "a retry line or a failure that shortens a long answer holds no part of a sign-in of the job",
      invariant: "release-messages-shortened-after-hiding",
    },
    "messages-hold-no-sign-in": {
      title: "a message built from commands and answers holds no sign-in, plain or encoded",
      invariant: "release-messages-hold-no-sign-in",
    },
  },
} as const satisfies TestFile;
