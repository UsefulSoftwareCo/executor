import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "sdk-app-remote-sessions",
  kind: "invariant",
  tests: {
    "own-session": {
      title:
        "a remote MCP session an app keeps is used only by calls of the client session that opened it, and another call is asked to open its own",
      invariant: "remote-session-stays-with-its-client-session",
    },
    "taking-turns": {
      title:
        "client sessions that take turns on one app each keep the remote session they opened, whichever one the app names",
      invariant: "remote-session-kept-between-turns",
    },
    "each-account": {
      title:
        "a call that holds several accounts goes on the remote session of the account it sends",
      invariant: "remote-session-kept-per-account",
    },
    "uncertain-session": {
      title:
        "a call whose account or server is not certain goes on a remote session of its own, and no call ends another client session's",
      invariant: "uncertain-remote-session-not-used",
    },
    "running-calls": {
      title:
        "a remote session an app closes while other calls are on it is ended only once the last of them has its answer",
      invariant: "remote-session-in-use-not-ended",
    },
    "unused-session": {
      title:
        "a remote session an app closes is ended once no other call is on it, however the last of them went",
      invariant: "closed-remote-session-ended",
    },
    "cold-worker": {
      title:
        "a sealed remote MCP session handle survives worker replacement while staying isolated and revoked on DELETE or 404",
      invariant: "remote-session-survives-worker-replacement",
    },
  },
} as const satisfies TestFile;
