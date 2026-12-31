import type { Feature } from "../../contracts/feature.ts";
import { cli, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "local.background-server",
  title: "Background server",
  summary:
    "Start, stop, inspect and configure the background Executor that local clients, agents and the dashboard share.",
  reaches: [
    reach(
      "cli",
      ["Run executor service start, stop, restart or status"],
      [
        cli("executor service"),
        cli("executor service start"),
        cli("executor service stop"),
        cli("executor service restart"),
        cli("executor service status"),
      ],
    ),
    reach(
      "cli",
      ["Run executor service get, set or unset with a setting: port, env or disabled"],
      [cli("executor service get"), cli("executor service set"), cli("executor service unset")],
    ),
    reach(
      "cli",
      ["Run executor serve to run in the foreground without opening a browser"],
      [cli("executor serve")],
    ),
    reach("desktop", ["File", "Server port…"]),
  ],
  behaviors: [
    {
      id: "start-prints-url",
      outcome: "works",
      observed:
        "executor service start starts the background server, or confirms that it runs, and prints its URL.",
      proof: "executor service status then prints the same URL, the version and the process.",
      surfaces: ["cli"],
    },
    {
      id: "stop-and-restart",
      outcome: "works",
      observed: "executor service stop stops the background server and restart starts it again.",
      proof: "executor service status prints stopped after stop, and a URL again after restart.",
      surfaces: ["cli"],
    },
    {
      id: "slow-start",
      outcome: "works",
      observed:
        "While the background server is too busy starting to answer, executor service start waits up to a minute for it instead of stopping it or starting another.",
      proof:
        "A second executor service start, run while the first server is still starting, says that it waits, prints the URL of that server and starts none.",
      surfaces: ["cli"],
    },
    {
      id: "hung-start-replaced",
      outcome: "works",
      observed:
        "When a background server does not answer for about a minute while it starts, executor service start says so and starts another.",
      proof: "The command prints the new server's URL, and another process answers there.",
      surfaces: ["cli"],
    },
    {
      id: "silent-server-replaced",
      outcome: "works",
      observed:
        "When a background server that was ready no longer answers, executor service start replaces it.",
      proof: "executor service status then names another process that answers.",
      surfaces: ["cli"],
    },
    {
      id: "setting-change-restarts",
      outcome: "works",
      observed:
        "Setting or removing port, env or disabled stops the background server so that it restarts with the change.",
      proof:
        "executor service get prints the new value, and the next start listens on the new port.",
      surfaces: ["cli"],
    },
    {
      id: "invalid-setting-is-refused",
      outcome: "refuses",
      observed:
        "An unknown setting name or an invalid value is refused with a message naming the problem.",
      proof: "executor service get still prints the previous settings.",
      surfaces: ["cli"],
    },
    {
      id: "serve-in-foreground",
      outcome: "works",
      observed:
        "executor serve runs Executor in the terminal without opening a browser until it is stopped.",
      proof:
        "The dashboard and the MCP endpoint answer while the command runs, and stop when it ends.",
      surfaces: ["cli"],
    },
    {
      id: "startup-timings",
      outcome: "works",
      observed:
        "executor serve logs how long startup takes before the local telemetry collector starts.",
      proof:
        "The diagnostics show elapsed time since process start and separate times for loading the CLI and server, reading settings, starting services, checking for a previous server, listening and locking the data directory.",
      surfaces: ["cli"],
    },
    {
      id: "locked-key-store",
      outcome: "refuses",
      observed:
        "On Linux, when the keyring is locked and its unlock window cannot be shown, starting Executor stops and says how to unlock the keyring or, on a new directory, how to keep the keys in a file.",
      proof:
        "executor serve exits 1 with that message, and Executor does not save keys to a file by itself.",
      surfaces: ["cli"],
    },
    {
      id: "waiting-for-key-store",
      outcome: "works",
      observed:
        "When the OS credential store does not answer within a few seconds, every command that starts Executor says that it waits for the store, how to unlock it and, on a new directory, how to keep the keys in a file.",
      proof:
        "executor service start prints the message while it waits, and choosing file storage as it says stops the waiting server.",
      surfaces: ["cli"],
    },
    {
      id: "helper-stopped",
      outcome: "refuses",
      observed:
        "When workerd, the helper program that runs apps, ends before it is ready, the command that started Executor names it with its exit code, the last lines it printed, where the log is and what to do next.",
      proof:
        "executor serve and executor service start exit 1 with that message and no internal code, with a helper that prints nothing and one that prints an error.",
      surfaces: ["cli"],
    },
    {
      id: "desktop-changes-port",
      outcome: "works",
      observed:
        "File › Server port… in the desktop app changes the port the local server listens on.",
      proof: "After the change, File › Open in browser opens the dashboard on the new port.",
      surfaces: ["desktop"],
    },
  ],
};
