import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "apps-host-command-variables",
  kind: "surface",
  surfaces: ["mcp"],
  tests: {
    "short-list-and-named-in-errors": {
      title:
        "a command an app starts gets the short list, what the app sets and what the server allows, and a failure names the variable that was not passed",
      verifies: ["tools.find-and-call/local-command-variables"],
    },
    "a-left-out-proxy-is-named": {
      title:
        "when a command an app starts did not get a proxy address with a login, a failure names the variable without its value, unless the person allowed it or the app chose the command's variables",
      verifies: ["tools.find-and-call/local-command-variables"],
    },
    "programs-of-the-login-shell-are-found": {
      title:
        "a command an app starts is found in the folders the person's login shell knows, unless the app sets PATH itself",
      verifies: ["tools.find-and-call/local-command-programs"],
    },
    "nothing-starts-for-a-caller-that-left": {
      title:
        "a command does not start when its caller has gone or the host has stopped before the login shell answered",
      verifies: ["tools.find-and-call/local-command-programs"],
    },
  },
} as const satisfies TestFile;
