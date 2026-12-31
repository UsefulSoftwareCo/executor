import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-service-start-wait",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "a-starting-server-is-kept": {
      title:
        "while the background server is too busy starting to answer, every service start waits for it, and one that joins says so and starts no server of its own",
      verifies: ["local.background-server/slow-start", "cli executor service start"],
    },
    "a-joined-start-is-not-silent": {
      title:
        "service start that joins a server which keeps answering that it is still starting says that it waits",
      verifies: ["local.background-server/slow-start", "cli executor service start"],
    },
    "a-server-hung-in-its-start-is-replaced": {
      title:
        "service start replaces a server that hangs while it starts, and says so instead of waiting in silence",
      verifies: ["local.background-server/hung-start-replaced", "cli executor service start"],
    },
    "a-silent-server-is-replaced": {
      title: "service start replaces a server that was ready and no longer answers",
      verifies: ["local.background-server/silent-server-replaced", "cli executor service start"],
    },
  },
} as const satisfies TestFile;
