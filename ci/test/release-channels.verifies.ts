import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "ci-release-channels",
  kind: "invariant",
  tests: {
    "next-beta-passes-every-release": {
      title:
        "the next beta is one more than the newest beta, moves to the next minor once a stable release has passed the betas, and ignores the 2.0.0 npm holds by mistake",
      invariant: "release-next-beta-passes-every-release",
    },
    "each-channel-moves-only-its-own-names": {
      title:
        "betas move the beta names until the first stable release, later previews move only the next names, a stable release takes the beta names along and the next names once it is newer, nobody on stable or on a beta is offered a preview, and the Docker tag latest never moves",
      invariant: "release-channels-kept-apart",
    },
    "stable-only-from-a-proven-commit": {
      title:
        "a stable release is refused unless it is switched on, started by hand from main in a new run, names a published beta of the same commit whose own run passed every check after publishing, leaves out nothing of the newest stable release and gives no beta user older code",
      invariant: "release-stable-only-when-proven",
    },
    "re-run-begins-no-stable-release": {
      title:
        "a re-run finishes a stable release only while its run still holds the publication, and never begins one or goes on after an unlock",
      invariant: "release-stable-begins-in-a-new-run",
    },
  },
} as const satisfies TestFile;
