import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-shared-call-reads",
  kind: "invariant",
  tests: {
    "waiting-calls-share-one-read": {
      title:
        "a hundred calls that wait for the same reads send a handful, each succeeds and has its own call record, and one call alone sends what it sends without sharing",
      invariant: "waiting-calls-of-a-chat-share-one-read",
    },
    "other-calls-do-not-share": {
      title:
        "calls do not share a read when their session, member, grant, app, accounts, pins, order of pins or approval mode differs",
      invariant: "calls-share-reads-only-with-the-same-caller",
    },
    "a-waiting-call-sees-what-changed": {
      title:
        "calls that wait while access is taken away run no app code, and those whose read had ended run as before",
      invariant: "shared-reads-begin-after-their-calls-arrived",
    },
    "others-go-on-without-one": {
      title:
        "waiting calls go on when one of them leaves, when the one that reads leaves, and when the shared read fails",
      invariant: "shared-reads-fail-or-end-for-one-call-alone",
    },
    "keys-are-read-for-each-call": {
      title:
        "calls with a personal access token send the statements they send without sharing and do not wait in line, and a deleted token runs nothing",
      invariant: "personal-access-tokens-are-read-for-each-call",
    },
    "a-line-keeps-to-its-connections": {
      title:
        "whoever arrives, leaves or fails, and however long reads take, those in a line never outnumber the connections, begin after everyone who shares them arrived, and answer everyone who stayed",
      invariant: "shared-reads-wait-only-for-a-connection",
    },
    "whatever-changes-the-answers-are-the-same": {
      title:
        "programs answer the same and use the same accounts with and without sharing, whatever changes between their calls",
      invariant: "sharing-reads-changes-no-answer",
    },
  },
} as const satisfies TestFile;
