import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-pinned-fetch",
  kind: "invariant",
  tests: {
    "retries-only-what-a-retry-can-change": {
      title:
        "a pinned download asks again only after a 403, a 429, a 5xx, a timeout or a dropped connection, at most its bound of attempts, and returns only bytes with the pinned SHA-256",
      invariant: "pinned-fetch-retries-only-transient-answers",
    },
    "bun-is-pinned-once": {
      title:
        "every platform a CI job runs on has a pinned Bun archive in bun.json, and each other place that names Bun's version names the pinned one",
      invariant: "bun-is-pinned-once",
    },
    "bun-comes-out-of-its-archive-unchanged": {
      title:
        "the executable read out of a Bun release archive is the bytes the archive holds for bun or bun.exe, stored or deflated, beside any other entries",
      invariant: "bun-comes-out-of-its-archive-unchanged",
    },
  },
} as const satisfies TestFile;
