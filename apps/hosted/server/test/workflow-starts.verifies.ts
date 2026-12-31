import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-workflow-starts",
  kind: "invariant",
  tests: {
    "starts-overlap": {
      title: "two workflow starts of one app with the same account do not wait for each other",
      invariant: "workflow-starts-overlap",
    },
    "changes-and-starts-take-turns": {
      title:
        "a workflow start and a removal of its app or account, or another version going live, never miss each other, whichever began first",
      invariant: "workflow-start-sees-its-app-and-accounts",
    },
    "app-changes-keep-their-place": {
      title:
        "another version that goes live while a start is being saved goes before the starts that come after it",
      invariant: "app-changes-go-before-later-starts",
    },
    "overlapping-starts-leave-a-gap": {
      title:
        "any other write that waits for one start goes before the starts that come at the end of a second",
      invariant: "workflow-starts-leave-a-gap",
    },
    "beside-an-older-server": {
      title:
        "a start and an older server's start with the same key give one run, and neither fails",
      invariant: "workflow-start-beside-older-server",
    },
    "one-run-per-key": {
      title: "two starts with the same key at the same time give the same run",
      invariant: "workflow-start-key-gives-one-run",
    },
  },
} as const satisfies TestFile;
