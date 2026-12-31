import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "hosted-app-and-access",
  kind: "invariant",
  tests: {
    "both-reads-start-together": {
      title:
        "listing an app's tools starts reading the app and the caller's access to it together, in one statement each",
      invariant: "app-and-access-start-together",
    },
    "refuses-as-one-after-the-other": {
      title:
        "listing an app's tools answers what reading the app and then the access does, whichever read ends first, fails, is refused or finds nothing",
      invariant: "app-and-access-refuse-as-in-turn",
    },
    "a-refusal-names-no-hidden-app": {
      title:
        "a person who left the organization gets one answer for every app, and another owner's app is answered as one that does not exist",
      invariant: "app-and-access-refusal-hides-apps",
    },
    "leaves-no-read-running": {
      title: "no read is left running once a list has answered, failed or been given up",
      invariant: "app-and-access-leave-nothing-running",
    },
  },
} as const satisfies TestFile;
