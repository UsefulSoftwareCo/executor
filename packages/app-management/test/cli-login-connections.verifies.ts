import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cli-login-connections",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "login-survives-closed-connections": {
      title:
        "executor login finishes, sending every request once, against a server that closes each kept connection just as the next request arrives on it",
      verifies: ["sign-in.cli-sign-in/code-approved-in-browser", "cli executor login"],
    },
  },
} as const satisfies TestFile;
