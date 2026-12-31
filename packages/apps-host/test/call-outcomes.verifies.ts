import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-call-outcomes",
  kind: "invariant",
  tests: {
    "failure-says-what-may-have-changed": {
      title:
        "a failed call of a tool that makes changes says that data may have changed, unless the call never reached the app, and a failed call of a tool known to only read never says so",
      invariant: "apps-host-failed-call-says-what-may-have-changed",
    },
  },
} as const satisfies TestFile;
