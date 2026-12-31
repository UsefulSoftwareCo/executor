import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "local-commands",
  kind: "surface",
  surfaces: ["local-api"],
  tests: {
    "asks-first": {
      title:
        "a command added on Local does not start, whoever answers with the API key, a paired browser or a browser page, until it is answered with the server's own password",
      verifies: ["apps.add-local-command/waits-for-the-person"],
    },
    "keeps-running": {
      title: "an allowed command keeps its state between calls and serves two calls at once",
      verifies: ["apps.add-local-command/runs-once-allowed"],
    },
    "changed-asks-again": {
      title:
        "a deploy that changes an allowed command stops it from running until the new command is allowed",
      verifies: ["apps.add-local-command/changed-command-asks-again"],
    },
    "other-variable-asks-again": {
      title: "a deploy that changes only a variable of an allowed command asks again",
      verifies: ["apps.add-local-command/changed-command-asks-again"],
    },
    "other-program-asks-again": {
      title: "a deploy that changes only the program of an allowed command asks again",
      verifies: ["apps.add-local-command/changed-command-asks-again"],
    },
    "other-folder-asks-again": {
      title: "a deploy that changes only the folder of an allowed command asks again",
      verifies: ["apps.add-local-command/changed-command-asks-again"],
    },
    "other-app-asks": {
      title: "an allowed command added again as another app has a question of its own",
      verifies: ["apps.add-local-command/waits-for-the-person"],
    },
    "tools-never-answer": {
      title:
        "no tool lists or answers the question, in any approval mode or tool mode, directly or from a program",
      verifies: ["apps.add-local-command/waits-for-the-person"],
    },
    "app-code-never-answers": {
      title: "an app's own code can neither read nor answer the question",
      verifies: ["apps.add-local-command/waits-for-the-person"],
    },
    "no-is-kept": {
      title: "a refused command does not run and is not asked about again",
      verifies: ["apps.add-local-command/refused-stays-refused"],
    },
    "edited-record": {
      title:
        "a stored answer that was edited or moved to another app is ignored after a restart, and an untouched one counts",
      verifies: ["apps.add-local-command/edited-record-refused"],
    },
    "secrets-named": {
      title:
        "secrets in a variable and in an argument reach the command, and neither the source, the question nor the answer shows them",
      verifies: ["apps.add-local-command/secrets-by-name"],
    },
    "open-secret": {
      title: "a key written into an argument, a variable or an address is refused and not repeated",
      verifies: ["apps.add-local-command/open-secret-refused"],
    },
  },
} as const satisfies TestFile;
