import type { Feature } from "../../contracts/feature.ts";
import { reach } from "../../implementation/build.ts";

export const feature: Feature = {
  id: "install.self-host-executor-1-data",
  title: "Start on Executor 1 data",
  summary:
    "A self-hosted server that would start on data from Executor 1 leaves it unchanged and says how to go on.",
  reaches: [
    reach("self-host-api", [
      "Mount the data volume of an Executor 1 server",
      "Start the server",
      "Read its log",
    ]),
  ],
  behaviors: [
    {
      id: "own-directory-refused",
      outcome: "refuses",
      observed:
        "When the server's data directory holds data from Executor 1, the server does not start. Its log says that nothing was changed, how to go on with Executor 1 and how to start this version beside it.",
      proof:
        "Every request gets a 503, the health check fails, and the files, owners and modes in the volume are as before.",
    },
    {
      id: "new-server-beside-refused",
      outcome: "refuses",
      observed:
        "When only the image was changed, so that Executor 1's volume is still at /data and this version has no data yet, the server does not start as a new, empty one. Its log says the same.",
      proof:
        "Every request gets a 503, the health check fails, and the files, owners and modes in the volume are as before.",
    },
    {
      id: "used-server-starts",
      outcome: "works",
      observed:
        "A server that already has its own data starts as usual while Executor 1's volume is still mounted, and its log names that volume.",
      proof: "The health check passes, and the Executor 1 volume is as before.",
    },
  ],
};
