import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-outbound-queue",
  kind: "invariant",
  tests: {
    "every-request-gets-its-turn": {
      title:
        "a program that sends more requests at once than its queue allows gets an answer to each, and one copy of AppData never has more than 55 of them waiting for an answer",
      invariant: "cloud-outbound-queue-answers-every-request",
    },
    "ended-requests-give-their-place-back": {
      title:
        "requests cancelled while they wait or run, failed ones and ones whose answer stays open unread each give their place back once, and a request cancelled while it waits never reaches the service",
      invariant: "cloud-outbound-queue-takes-places-back-once",
    },
  },
} as const satisfies TestFile;
