import type { Feature } from "../../contracts/feature.ts";
import { cli, http, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "apps.add-local-command",
  title: "Add an MCP server that starts with a command",
  summary:
    "An agent adds an MCP server that runs as a command on this computer, and the person at the computer decides whether that command may run.",
  reaches: [
    reach(
      "local-api",
      ["Call localCommands.add with the program, its arguments and its variables"],
      [
        http("POST", "/v1/local-commands"),
        http("GET", "/api/local-commands/questions"),
        http("POST", "/api/local-commands/questions/:question"),
      ],
    ),
    reach(
      "cli",
      ["Run executor local-commands in a terminal", "Type allow or no"],
      [cli("executor local-commands")],
    ),
    reach("desktop", ["Answer the window that asks about the command"]),
  ],
  behaviors: [
    {
      id: "waits-for-the-person",
      outcome: "refuses",
      observed:
        "A command added this way does not run until the person at the computer allows it. Until then the app's tools say so, and neither the API key, a paired browser nor an agent's connection can answer.",
      proof: "No process starts, and the question is still open after each attempt.",
      surfaces: ["local-api"],
    },
    {
      id: "runs-once-allowed",
      outcome: "works",
      observed:
        "Once allowed, the app lists and calls the server's tools, and the server keeps its state between calls.",
      proof: "Two calls to a counter return one and then two from the same process.",
      surfaces: ["local-api"],
    },
    {
      id: "changed-command-asks-again",
      outcome: "refuses",
      observed:
        "A deploy that changes the program, an argument, the folder or a variable stops working until the person allows the new command, and the question shows the earlier one.",
      proof: "The changed command does not start, and the open question names both commands.",
      surfaces: ["local-api"],
    },
    {
      id: "refused-stays-refused",
      outcome: "refuses",
      observed: "After a no, the same command is not asked about again and does not run.",
      proof: "The app's tools say that the person refused, and no new question opens.",
      surfaces: ["local-api"],
    },
    {
      id: "edited-record-refused",
      outcome: "refuses",
      observed: "A stored answer that was edited or moved to another app does not count.",
      proof: "After a restart with the edited file, the command does not start and asks again.",
      surfaces: ["local-api"],
    },
    {
      id: "secrets-by-name",
      outcome: "works",
      observed:
        "A secret in a variable or an argument is only named in the source and the question, and reaches the server when it starts.",
      proof:
        "The server receives the value, while the app's source, the question and the tool's answer never show it.",
      surfaces: ["local-api"],
    },
    {
      id: "open-secret-refused",
      outcome: "refuses",
      observed:
        "A command with a key or password written into it is refused before anything is saved.",
      proof: "No app is created, and the answer names the argument without repeating it.",
      surfaces: ["local-api"],
    },
    {
      id: "answer-in-terminal",
      outcome: "works",
      observed:
        "The command shows the program, every argument, the folder and the variables, and takes a typed answer.",
      proof: "After allow, the app's tools work.",
      surfaces: ["cli"],
    },
    {
      id: "terminal-only",
      outcome: "refuses",
      observed:
        "Without a real terminal, or in one that an agent started, the command refuses and changes nothing.",
      proof: "It exits with an error, and the question is still open.",
      surfaces: ["cli"],
    },
    {
      id: "answer-in-window",
      outcome: "works",
      observed:
        "The desktop app opens a window with the whole command. Allow works only once its end was in view.",
      proof: "After Allow, the app's tools work.",
      surfaces: ["desktop"],
    },
  ],
};
