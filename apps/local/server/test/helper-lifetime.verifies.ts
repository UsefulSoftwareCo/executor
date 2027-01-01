import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-helper-lifetime",
  kind: "invariant",
  tests: {
    idle: {
      title: "an idle server releases its app runtime after a hard kill",
      invariant: "local-helper-lifetime-idle",
    },
    busy: {
      title: "a hard kill ends the app runtime even while a tool waits for a response",
      invariant: "local-helper-lifetime-busy",
    },
    starting: {
      title: "a hard kill during startup releases the app runtime before readiness",
      invariant: "local-helper-lifetime-starting",
    },
    collector: {
      title: "the collector launcher stops its child when the server dies",
      invariant: "local-helper-lifetime-collector",
    },
    strangers: {
      title:
        "a restart spares unrelated orphans with the same name, open storage or a reused server PID",
      invariant: "local-helper-lifetime-strangers",
    },
    "reused-pid": {
      title:
        "an unrelated process with the old server's PID and a different start time cannot block takeover",
      invariant: "local-helper-lifetime-reused-pid",
    },
    isolation: {
      title: "a restart leaves another data directory's abandoned helpers running",
      invariant: "local-helper-lifetime-isolation",
    },
    takeover: {
      title:
        "taking over a dead server's lock ends its previous app runtime and keeps the other server's runtime",
      invariant: "local-helper-lifetime-takeover",
    },
  },
} as const satisfies TestFile;
