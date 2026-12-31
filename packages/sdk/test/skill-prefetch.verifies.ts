import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-skill-prefetch",
  kind: "invariant",
  tests: {
    "a-missing-check-refuses": {
      title:
        "an app whose check has no answer in the statement it shares with others is refused, and the others are served",
      invariant: "skill-prefetch-missing-check-refuses",
    },
  },
} as const satisfies TestFile;
