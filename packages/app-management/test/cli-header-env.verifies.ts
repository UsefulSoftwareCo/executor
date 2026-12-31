import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cli-header-env",
  kind: "surface",
  surfaces: ["cli"],
  tests: {
    "login-saves-header-variables": {
      title:
        "executor login --header-env signs in through an access proxy, later commands send the headers from the environment, and only the variable names are saved",
      verifies: [
        "sign-in.cli-sign-in/headers-from-environment",
        "cli executor login",
        "cli executor whoami",
        "cli executor apps list",
        "cli executor logout",
      ],
    },
    "headers-stay-on-host": {
      title: "login and renewal keep proxy headers off separate OAuth and MCP origins",
      verifies: [
        "sign-in.cli-sign-in/headers-stay-on-host",
        "cli executor login",
        "cli executor whoami",
      ],
    },
    "headers-stop-at-redirects": {
      title:
        "a host that redirects an API, MCP, whoami or discovery request elsewhere fails the command, and the other origin receives nothing",
      verifies: [
        "sign-in.cli-sign-in/headers-stay-on-host",
        "cli executor apps list",
        "cli executor whoami",
        "cli executor search",
      ],
    },
    "header-env-for-one-command": {
      title:
        "--header-env on executor apps list sends the headers with a pasted access token for that run only",
      verifies: ["sign-in.cli-sign-in/headers-for-one-command", "cli executor apps list"],
    },
    "unset-header-variable-refused": {
      title:
        "a saved header whose variable is not set fails the command before any request and names the variable",
      verifies: ["sign-in.cli-sign-in/header-variable-unset", "cli executor whoami"],
    },
  },
} as const satisfies TestFile;
