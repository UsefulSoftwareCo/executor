import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "app-management-catalog-follow",
  kind: "invariant",
  tests: {
    "follow-keeps-linked-accounts": {
      title:
        "a catalog release whose sign-in, hosts, account requirement or storage differs from the running version leaves the app on its version, with its linked account and tool calls working",
      invariant: "catalog-follow-keeps-linked-accounts",
    },
    "follow-moves-untouched-copies": {
      title:
        "an untouched catalog copy moves to a reviewed release: the same linked account runs the new version, the saved source follows, and nothing else about the app changes",
      invariant: "catalog-follow-moves-untouched-copies",
    },
    "follow-needs-the-saved-source": {
      title:
        "an app whose running version is not exactly its saved source keeps both, up to the moment the release is saved, and a release that is saved but does not go live is taken back out of the source",
      invariant: "catalog-follow-needs-the-saved-source",
    },
    "follow-respects-the-choice": {
      title:
        "an app set to stay on its version stays there, also when that is chosen while a release builds or right before it goes live, and follows the catalog again once updates are allowed",
      invariant: "catalog-follow-respects-the-choice",
    },
    "follow-says-who-gets-updates": {
      title:
        "a catalog app's settings say whether it gets updates, or that it was edited, went back to an older version, has background work or an unknown version, and nothing for other apps",
      invariant: "catalog-follow-says-who-gets-updates",
    },
    "follow-leaves-other-apps": {
      title:
        "an edited app, one put back on an older version, one from elsewhere, one on a version the release was not reviewed against, one with a schedule, webhook or workflow run and one that stores data keep their version, and a report changes nothing",
      invariant: "catalog-follow-leaves-other-apps",
    },
  },
} as const satisfies TestFile;
