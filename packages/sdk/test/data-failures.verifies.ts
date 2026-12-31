import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-data-failures",
  kind: "invariant",
  tests: {
    "a-failed-call-records-its-kind": {
      title:
        "when an app's database call fails in the runtime, the trace names the kind of failure in fixed words, and the caller gets the same answer whatever the kind",
      invariant: "app-data-failures-record-their-kind",
    },
    "app-text-stays-inside": {
      title:
        "text an app puts in an error it throws, while loading or in a call, reaches no trace, no log Executor writes and no caller",
      invariant: "app-data-failures-keep-app-text-inside",
    },
    "releases-read-each-other": {
      title:
        "during a deploy, a runner reads the failures of an older and of a later data supervisor, and an older runner reads this one's",
      invariant: "app-data-failures-cross-releases",
    },
  },
} as const satisfies TestFile;
