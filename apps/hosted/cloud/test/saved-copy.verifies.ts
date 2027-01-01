import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-saved-copy",
  kind: "invariant",
  tests: {
    "large-sources-share-room": {
      title:
        "large sources take turns with large tool lists through encoding, small reads go ahead, and waiting, failed and cancelled reads give their room back",
      invariant: "cloud-large-sources-share-room",
    },
    "unread-sources-give-their-room-back": {
      title:
        "a large source in a batch that the browser leaves before that answer is sent gives its room back at once",
      invariant: "cloud-unread-large-sources-give-their-room-back",
    },
    "new-apps-take-turns-too": {
      title:
        "the first source of a new app takes turns with other large sources, whether it is cloned or recovered, and so do stored files that a small source names when they are large together",
      invariant: "cloud-new-apps-take-turns-for-large-sources",
    },
    "a-copy-past-the-limit-is-never-loaded": {
      title:
        "a saved copy larger than the limit is not loaded, also when it replaced a small one while the source was being read, and the repository is read instead",
      invariant: "cloud-saved-copy-read-stays-within-its-limit",
    },
    "an-outdated-copy-is-forgotten": {
      title:
        "reading a saved copy that is behind the repository makes the next read go to the repository",
      invariant: "cloud-saved-copy-read-checks-the-repository",
    },
  },
} as const satisfies TestFile;
