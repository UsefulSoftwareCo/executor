import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-session-answers",
  kind: "invariant",
  tests: {
    "records-first-then-the-answer": {
      title:
        "a chat session's answer goes out once its records are written, tool lists are refreshed only from then on, while other work of the request still runs, and that work, the connections, the analytics and the telemetry then end in this order, also when the work breaks",
      invariant: "cloud-session-answers-wait-only-for-records",
    },
    "a-quiet-call-opens-in-time": {
      title:
        "a call that is quiet for five seconds gets its stream then, also while a record is still being written, and a faster call waits up to five seconds for that record",
      invariant: "cloud-session-answers-streams-open-in-time",
    },
    "a-paused-programs-records-count-too": {
      title:
        "an answer waits for the records of a program that an earlier request of the session started",
      invariant: "cloud-session-answers-wait-for-earlier-programs-records",
    },
    "only-programs-leave-refreshes": {
      title:
        "a chat session's program leaves tool list refreshes for after its answer, and a direct call, a page and a request that was already answered do not",
      invariant: "cloud-session-answers-only-programs-leave-refreshes",
    },
    "left-work-starts-in-time": {
      title:
        "work that is left for after the answer starts with the answer, or five seconds after it was left when the answer takes longer",
      invariant: "cloud-session-answers-left-work-starts-in-time",
    },
    "waits-when-unfinished-requests-pile-up": {
      title:
        "an answer goes out at once while fewer than 16 answered requests of the server are unfinished, and waits for its own work from then on",
      invariant: "cloud-session-answers-wait-when-unfinished-requests-pile-up",
    },
  },
} as const satisfies TestFile;
