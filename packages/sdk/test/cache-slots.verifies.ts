import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cache-slots",
  kind: "invariant",
  tests: {
    "large-saves-do-not-overload": {
      title:
        "a run that saves several large catalogs keeps few writes in the store's queue, so none is refused and a read does not wait for the waiting ones",
      invariant: "cache-writes-do-not-crowd-the-store",
    },
  },
} as const satisfies TestFile;
