import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-run-copies",
  kind: "invariant",
  tests: {
    "only-copies-without-a-run-are-removed": {
      title:
        "clearing removes a copy only when the run that made it is over and nothing uses it, whatever other runs, machines and process ids there are beside it",
      invariant: "run-copies-outlive-only-their-run",
    },
    "a-stopped-run-gives-up-its-copy": {
      title: "a run that is asked to stop gives up its copy before it ends",
      invariant: "a-stopped-run-gives-up-its-copy",
    },
    "a-half-removed-copy-can-still-be-cleared": {
      title: "a run that is killed while it removes its copy leaves the rest to the next clearing",
      invariant: "a-half-removed-run-copy-keeps-its-record",
    },
  },
} as const satisfies TestFile;
