import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cli-sign-in-renewal",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "profiles-stay-separate": {
      title: "saved profiles on one host renew independently and never switch on failure or logout",
      verifies: [
        "sign-in.cli-sign-in/profiles",
        "cli executor profiles",
        "cli executor switch",
        "cli executor apps list",
        "cli executor whoami",
      ],
    },
    "next-command-uses-renewed-sign-in": {
      title:
        "a command after a renewal presents the refresh token that renewal issued, not the one it replaced",
      verifies: ["sign-in.cli-sign-in/stays-signed-in", "cli executor whoami"],
    },
    "refused-renewal-asks-for-login": {
      title:
        "a refused renewal says to run executor login, and after signing in again the next command works",
      verifies: [
        "sign-in.cli-sign-in/renewal-refused",
        "cli executor whoami",
        "cli executor login",
      ],
    },
    "failed-renewal-keeps-sign-in": {
      title:
        "a host error during renewal is reported as the host's failure, and the sign-in works once the host answers",
      verifies: ["sign-in.cli-sign-in/renewal-host-failed", "cli executor whoami"],
    },
    "locked-store-does-not-hang": {
      title:
        "with a locked credential store and nowhere to show its prompt, login saves to a file, and logout says the store could not be checked",
      verifies: [
        "sign-in.cli-sign-in/locked-store",
        "cli executor login",
        "cli executor whoami",
        "cli executor logout",
      ],
    },
  },
} as const satisfies TestFile;
