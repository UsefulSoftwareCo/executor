import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "self-host-resumed-approvals",
  kind: "invariant",
  tests: {
    "approval-is-decided-when-the-call-is-sent": {
      title:
        "a new-format app's call whose question is answered, also after a restart, follows the approval rule its tool has then, keeps the answer while approval waits, and runs at most once",
      invariant: "answered-calls-follow-the-current-approval-rule",
    },
    "an-approval-covers-one-call": {
      title:
        "a call that a person approved before its question goes on without another approval, also after a restart, and is put up for approval again when its tool's definition or its accounts have changed",
      invariant: "approvals-cover-one-answered-call",
    },
    "an-answer-sends-a-call-on-once": {
      title:
        "an answer sends a new-format app's call on only once its saved question is removed, so the same answer sent again, also after a restart, never runs the call twice",
      invariant: "an-answer-sends-a-call-on-once",
    },
    "a-call-that-stops-after-its-question-says-so": {
      title:
        "when a new-format app's call stops after its tool asked a question, the answer says that the earlier part may have changed data, however the call stops, also after a restart or a second approval",
      invariant: "stopped-calls-say-what-ran-before-the-question",
    },
  },
} as const satisfies TestFile;
