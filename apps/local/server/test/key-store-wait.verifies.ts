import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-key-store-wait",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "locked-keyring-stops-the-start": {
      title:
        "with a locked keyring and nowhere to show its unlock window, a start stops and says how to unlock it, and saves no keys",
      verifies: ["local.background-server/locked-key-store", "cli executor serve"],
    },
    "an-unanswered-store-is-named": {
      title:
        "while the credential store does not answer, every start command says what Executor waits for, and choosing the file storage it offers ends the wait",
      verifies: [
        "local.background-server/waiting-for-key-store",
        "cli executor service start",
        "cli executor service set",
        "cli executor service status",
      ],
    },
  },
} as const satisfies TestFile;
