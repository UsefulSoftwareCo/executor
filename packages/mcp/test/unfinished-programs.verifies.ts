import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "mcp-unfinished-programs",
  kind: "invariant",
  tests: {
    "a-timer-until-the-last-one-has-closed": {
      title:
        "a server without programs has no timer, and one whose program has answered but still closes a call has one until a second after the call ends",
      invariant: "mcp-timers-follow-unfinished-programs",
    },
    "an-interrupted-start-leaves-nothing": {
      title:
        "a program whose client leaves at any step of its start is not counted as running afterwards",
      invariant: "mcp-interrupted-starts-leave-nothing",
    },
    "a-failed-start-leaves-nothing": {
      title:
        "a program whose start fails, such as in the host's own tracing, is not counted as running afterwards",
      invariant: "mcp-failed-starts-leave-nothing",
    },
    "approvals-expire-on-time": {
      title:
        "an approval nobody answers ends its program within a second of its expiry, also when earlier programs have come and gone",
      invariant: "mcp-approvals-expire-within-a-second",
    },
    "old-ends-are-forgotten": {
      title:
        "a server without programs says how an approval ended for 30 minutes, and then has no record of it",
      invariant: "mcp-ended-approvals-are-forgotten",
    },
    "ends-are-bounded": {
      title:
        "when 4,200 approvals have ended, the server remembers how the last 4,096 ended and no more",
      invariant: "mcp-ended-approvals-are-bounded",
    },
  },
} as const satisfies TestFile;
