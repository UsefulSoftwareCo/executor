import type { Feature } from "../../contracts/feature.ts";
import { cli, reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "local.rotate-api-key",
  title: "Rotate local API key",
  summary: "Replace the API key that local clients use to reach the Executor on this computer.",
  reaches: [
    reach(
      "cli",
      ["Run executor service rotate-key", "Run executor service restart"],
      [cli("executor service rotate-key")],
    ),
    reach("desktop", ["File", "Rotate local API key…"]),
  ],
  behaviors: [
    {
      id: "rotate-then-restart",
      outcome: "works",
      observed:
        "The command saves a new key and says to restart the server and update clients that used the previous key.",
      proof:
        "After a restart, a client using the old key is refused and one using the new key is served.",
      surfaces: ["cli"],
    },
    {
      id: "desktop-rotates",
      outcome: "works",
      observed: "The desktop menu item replaces the key and restarts the local server.",
      proof: "Clients configured with the old key are refused afterwards.",
      surfaces: ["desktop"],
    },
    {
      id: "server-that-will-not-stop",
      outcome: "fails",
      observed:
        "When the background server does not stop, the desktop app says so and that the API key was not changed.",
      proof: "Clients using the existing key keep working.",
      surfaces: ["desktop"],
    },
  ],
};
