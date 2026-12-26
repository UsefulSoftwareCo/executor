import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-gathered-checks",
  kind: "invariant",
  tests: {
    "each-answer-is-its-own-and-fresh": {
      title:
        "checks gathered into shared rounds each get their own answer, from a round that began after they asked, even when the check that ran the round is cancelled",
      invariant: "gathered-checks-own-fresh-answers",
    },
    "a-lost-round-is-tried-again-then-asked-alone": {
      title:
        "a shared round that fails or hangs is tried once more, and when that is lost too its checks and all later ones are asked one by one, so no check waits for longer than the tries may take",
      invariant: "gathered-checks-survive-lost-rounds",
    },
  },
} as const satisfies TestFile;
