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
  },
} as const satisfies TestFile;
