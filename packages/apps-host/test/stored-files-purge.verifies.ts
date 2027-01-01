import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-stored-files-purge",
  kind: "invariant",
  tests: {
    "deletes-in-batches": {
      title:
        "an app's stored files are deleted a few thousand at a time, each request goes on where the last one ended, and only a request that finds none left says so",
      invariant: "apps-host-files-purge-in-batches",
    },
    "answers-in-time": {
      title:
        "a request that deletes stored files answers after about a minute when the store is slow, and the next one goes on",
      invariant: "apps-host-files-purge-answers-in-time",
    },
    "keeps-what-it-deleted": {
      title:
        "a request that fails part way keeps the files it deleted, is not reported as finished, and leaves other apps' files alone",
      invariant: "apps-host-files-purge-keeps-progress",
    },
  },
} as const satisfies TestFile;
