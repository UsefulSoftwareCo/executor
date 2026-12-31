import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-remote-starter",
  kind: "invariant",
  tests: {
    "only-two-looks-in-a-row-count": {
      title:
        "a run counts its starting command as gone only after two looks in a row found it gone, and a failed look counts as none",
      invariant: "remote-run-outlives-a-failed-look",
    },
    "a-wanted-run-goes-on": {
      title:
        "a run whose starting command is gone ends when nobody keeps it in time, before its own limit, and never once it is kept",
      invariant: "remote-run-alone-ends-unless-kept",
    },
    "a-reused-number-is-not-the-starter": {
      title:
        "another process with the starting command's number, or one that has already ended, is not the starting command",
      invariant: "remote-starter-is-known-by-its-start",
    },
    "work-lands-in-the-temporary-folder": {
      title:
        "a run keeps its files in the temporary folder it is given, unless a connection cannot use that path, and old files are looked for in both places",
      invariant: "remote-work-lands-in-the-temporary-folder",
    },
    "only-what-nobody-uses-is-cleared": {
      title:
        "what a run left is cleared after an hour only when everyone who used it was looked up and is gone",
      invariant: "remote-clears-only-what-nobody-uses",
    },
  },
} as const satisfies TestFile;
