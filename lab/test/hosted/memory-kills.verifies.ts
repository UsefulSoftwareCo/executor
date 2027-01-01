import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-memory-kills-real",
  kind: "invariant",
  tests: {
    "a-child-killed-in-the-run-counts": {
      title:
        "a child process the kernel really killed for memory inside the run's own container is counted there",
      invariant: "memory-kills-in-the-run-count",
    },
    "a-killed-container-of-the-run-counts": {
      title:
        "a container the run started is named when the kernel really killed its main process, or only a child of it, for memory",
      invariant: "memory-kills-in-started-containers-count",
    },
    "a-kill-elsewhere-does-not-count": {
      title:
        "a real kill in another container, which the whole machine's count shows, is not counted for the run",
      invariant: "memory-kills-elsewhere-do-not-count",
    },
  },
} as const satisfies TestFile;
