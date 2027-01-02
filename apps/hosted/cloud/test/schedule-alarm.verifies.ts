import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-schedule-alarm",
  kind: "invariant",
  tests: {
    "a-quiet-coordinator-sleeps": {
      title: "with nothing due, Cloud's schedule coordinator makes one pass an hour",
      invariant: "cloud-quiet-coordinator-sleeps",
    },
    "due-work-starts-on-time": {
      title:
        "due work starts on time on Cloud while the coordinator sleeps, and within a minute after a lost wake, a lost or held alarm or a storage outage",
      invariant: "cloud-due-work-starts-while-the-coordinator-sleeps",
    },
  },
} as const satisfies TestFile;
