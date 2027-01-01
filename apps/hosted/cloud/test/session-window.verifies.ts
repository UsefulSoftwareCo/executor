import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-session-window",
  kind: "invariant",
  tests: {
    "closes-a-minute-after-the-last-request": {
      title:
        "a session object keeps its database connection while a request runs and for 60 s after the last one, then closes it",
      invariant: "cloud-session-connections-close-after-a-minute",
    },
    "waiting-program-outlives-late-alarms": {
      title:
        "a program waiting for approval keeps a database connection open, and can be resumed after 14 minutes with alarms that come 45 s late, three minutes late or never",
      invariant: "cloud-waiting-programs-outlive-late-alarms",
    },
    "busy-session-holds-with-a-new-connection": {
      title:
        "a program that starts to wait after 20 minutes of requests on one connection can be resumed after 14 minutes with no alarm at all",
      invariant: "cloud-waiting-programs-hold-with-a-new-connection",
    },
    "lost-connection-is-opened-again": {
      title: "a waiting program's session object opens a connection again within 30 s of losing it",
      invariant: "cloud-waiting-programs-replace-a-lost-connection",
    },
    "window-starts-again-after-the-last-program": {
      title:
        "a session object keeps its connection while any program waits, and closes it 60 s after the last one is answered, denied, cancelled, failed, interrupted or expired",
      invariant: "cloud-session-connections-close-after-the-last-program",
    },
    "waiting-program-is-held-by-its-alarm": {
      title:
        "with a database that refuses connections, a program waiting for approval is not failed and can be resumed ten minutes later, and its object leaves memory once the program ended",
      invariant: "cloud-waiting-programs-hold-their-object",
    },
    "session-continues-after-eviction": {
      title:
        "an idle session object leaves memory 60 s after its last request, also when a program ran in it, and the next request continues the same session",
      invariant: "cloud-sessions-continue-after-eviction",
    },
    "ended-approvals-outlive-eviction": {
      title:
        "after a session object with 4,701 approvals has left memory, the first one, which ended after 4,400 of the others, is still known to have expired",
      invariant: "cloud-ended-approvals-outlive-eviction",
    },
    "ends-are-forgotten-in-order": {
      title:
        "of 4,999 answered approvals the store keeps the 4,096 that ended last, also when hundreds ended in the same millisecond or an earlier version stored some without saying when they ended, and an open one is kept",
      invariant: "cloud-ends-are-forgotten-in-order",
    },
    "session-in-use-outlives-opened-sessions": {
      title:
        "a session that was used again continues after a restart although its client opened thousands of sessions since, and the number of stored sessions stays bounded",
      invariant: "cloud-sessions-in-use-stay-stored",
    },
    "session-in-use-outlives-a-log-level-change": {
      title:
        "a session that was used again and then changed its log level continues after a restart, although its client opened thousands of sessions right after the change",
      invariant: "cloud-sessions-in-use-keep-their-place",
    },
    "session-with-a-running-call-outlives-a-restart": {
      title:
        "a session whose first call was still running when its object restarted continues, although thousands of sessions were opened during the call and more after the restart",
      invariant: "cloud-sessions-with-a-request-stay-stored",
    },
  },
} as const satisfies TestFile;
