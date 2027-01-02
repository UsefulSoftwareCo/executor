import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "lab-cloud-start",
  kind: "invariant",
  tests: {
    "one-clouds-processes-never-lock-each-other-out": {
      title:
        "processes of one Cloud that open the runtime's shared databases at the same moment all start, in a new storage directory and in one that an earlier Cloud left",
      invariant: "cloud-start-processes-never-lock-each-other-out",
    },
    "a-reported-start-error-ends-the-start": {
      title:
        "a part of Cloud that reports an error before it is up ends the start with that error in the message, and no other output ends it, however long the start takes",
      invariant: "cloud-start-ends-with-the-error-a-part-reported",
    },
  },
} as const satisfies TestFile;
