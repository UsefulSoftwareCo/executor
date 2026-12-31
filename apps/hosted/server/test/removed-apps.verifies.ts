import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-removed-apps",
  kind: "invariant",
  tests: {
    "a-busy-app-goes-in-groups": {
      title:
        "removing an app with many runs removes the app and its unfinished runs at once, and the rest of its rows in small groups afterwards, also one written late",
      invariant: "removed-app-rows-go-in-groups",
    },
    "a-removal-that-is-not-recorded-changes-nothing": {
      title: "a removal that can't record the app keeps the app and every row of it",
      invariant: "app-removal-is-recorded-or-refused",
    },
    "only-recorded-removals-are-erased": {
      title:
        "rows of an app that is missing without a recorded removal stay, and so do those of an organization's apps while it waits to be removed",
      invariant: "only-recorded-app-removals-are-erased",
    },
    "an-app-that-exists-loses-nothing": {
      title:
        "an app that exists keeps its rows although its removal is recorded, also when it comes back while they are being erased",
      invariant: "existing-app-loses-no-rows",
    },
    "an-app-being-created-loses-nothing": {
      title:
        "erasing an earlier app's rows and creating an app with the same ID wait for each other, whichever began first, and the new app keeps its own rows",
      invariant: "erase-waits-for-app-being-created",
    },
    "a-stopped-pass-is-continued": {
      title:
        "erasing a removed app's rows waits for a large vacuum, and goes on after a failure or a full pass until nothing is left",
      invariant: "removed-app-erase-goes-on-until-done",
    },
  },
} satisfies TestFile;
