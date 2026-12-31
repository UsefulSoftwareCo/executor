import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-cache-full",
  kind: "invariant",
  tests: {
    "oldest-entries-go-first": {
      title:
        "a cache past its byte limit removes its longest unwritten entries, at most about a twentieth of it, and keeps the new entries and a running load's lease",
      invariant: "app-cache-full-makes-room",
    },
    "many-small-entries": {
      title: "a cache past its entry limit makes room and takes the write",
      invariant: "app-cache-many-entries-make-room",
    },
    "only-cache-entries-go": {
      title: "making room leaves every other table and another app's store unchanged",
      invariant: "app-cache-eviction-keeps-to-its-own-entries",
    },
  },
} as const satisfies TestFile;
