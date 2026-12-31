import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-recorded-kinds",
  kind: "invariant",
  tests: {
    "a-late-lookup-still-names-the-kind": {
      title:
        "a call is answered before its app's tools are listed, and its record still says whether it only reads",
      invariant: "calls-are-recorded-with-a-late-kind",
    },
    "a-written-record-gets-its-kind-later": {
      title:
        "the record of a failed call, or of one whose app is slow to list, is written without waiting and gets its kind once it is known",
      invariant: "written-records-get-their-kind-later",
    },
    "new-format-calls-name-their-kind": {
      title: "a new-format app's call is recorded with whether it only reads",
      invariant: "new-format-calls-are-recorded-with-their-kind",
    },
    "an-unknown-kind-is-not-guessed": {
      title: "a call whose app cannot be listed, or has no such tool, is recorded without a kind",
      invariant: "unknown-call-kinds-are-not-guessed",
    },
  },
} as const satisfies TestFile;
