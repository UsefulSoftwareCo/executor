import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-patient-commands",
  kind: "invariant",
  tests: {
    "a-rate-limit-is-waited-out": {
      title:
        "a command refused by a rate limit runs again every minute within one time that every command of the job shares, at once or one after the other, and any other refusal comes back at once",
      invariant: "release-waits-out-rate-limits",
    },
    "no-wait-begins-late": {
      title: "no command begins to wait once the job's last minute for waiting has passed",
      invariant: "release-waits-end-before-the-job",
    },
    "only-the-failure-is-read": {
      title: "a refusal is a rate limit only when the failure says so, not when an answer does",
      invariant: "release-limit-read-from-the-failure",
    },
    "a-repeat-asks-first": {
      title: "a command is repeated only while what has to hold before a repeat still holds",
      invariant: "release-repeats-only-while-allowed",
    },
  },
} as const satisfies TestFile;
