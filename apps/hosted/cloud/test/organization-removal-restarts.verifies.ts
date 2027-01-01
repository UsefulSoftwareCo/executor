import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-organization-removal-restarts",
  kind: "invariant",
  tests: {
    "only-failed-restartable-removals": {
      title:
        "the daily job restarts only a removal whose run failed over an hour ago and that began as a restartable one or is held, and never one that began before",
      invariant: "organization-removal-restarts-only-what-began-restartable",
    },
    "late-erase-is-reported": {
      title: "a deleted organization more than a day past the date to be erased is reported once",
      invariant: "an-erase-over-a-day-late-is-reported",
    },
    "missing-owner-is-reported": {
      title: "an organization that has members but no owner is reported, unless it is being erased",
      invariant: "an-organization-without-an-owner-is-reported",
    },
  },
} as const satisfies TestFile;
