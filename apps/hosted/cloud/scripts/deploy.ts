import { spawnSync } from "node:child_process";
import {
  packageDeployRefused,
  productionRefusal,
} from "../src/infrastructure/production-deploy.ts";

const [mode, ...args] = process.argv.slice(2);
if (packageDeployRefused(args, process.env)) {
  process.stderr.write(`${productionRefusal}\n`);
  process.exit(1);
}

const run = (command: string, args: string[]) => {
  const child = spawnSync(command, args, { stdio: "inherit" });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
};

if (mode === "with-cloud") {
  run("bun", ["run", "with:cloud", "bun", "run", "--cwd", "apps/hosted/cloud", "deploy", ...args]);
} else {
  run("bun", ["run", "--cwd", "../../..", "apps:build", "--fresh"]);
  run("node", ["scripts/build-framework.ts"]);
  run("alchemy", ["deploy", ...args]);
}
