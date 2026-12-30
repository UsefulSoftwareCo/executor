import { spawnSync } from "node:child_process";
import { sharedOfflineEnvironment } from "../lab/src/contracts/offline.ts";

const [command, ...args] = process.argv.slice(2);
if (command === undefined) {
  console.error(
    "Usage: node scripts/offline.ts <command> [arguments...]: runs the command with every tool's own network calls turned off.",
  );
  process.exit(2);
}
const result = spawnSync(command, args, {
  stdio: "inherit",
  env: { ...process.env, ...sharedOfflineEnvironment, npm_config_offline: "true" },
});
process.exit(result.status ?? 1);
