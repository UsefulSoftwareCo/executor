import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = process.cwd();
const scratch = mkdtempSync(join(tmpdir(), "gate-plan-loads-"));
try {
  for (const directory of ["ci/src", "journeys/src"])
    cpSync(join(root, directory), join(scratch, directory), { recursive: true });
  const loaded = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      'for (const module of ["plan.ts", "plan-render.ts", "forge-github-env.ts"]) await import(`./ci/src/implementation/gate/${module}`);',
    ],
    { cwd: scratch, encoding: "utf8", env: { PATH: process.env.PATH ?? "" } },
  );
  if (loaded.status !== 0) {
    process.stderr.write(
      `The gate's planner runs before any install, so it and the journey declarations it reads must load with no dependencies. It did not:\n${loaded.stderr.split("\n").slice(0, 6).join("\n")}\nMove what a declaration needs into a contracts module that imports no package.\n`,
    );
    process.exit(1);
  }
  const entries = [
    ["ci/src/cli.ts", "--help"],
    ["ci/src/cli.ts", "gate-plan", "--help"],
    ["ci/src/cli.ts", "install", "--help"],
  ].map((args) =>
    spawnSync(process.execPath, args, {
      cwd: scratch,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "" },
    }),
  );
  const entry = entries.find((result) => result.status !== 0);
  if (entry !== undefined) {
    process.stderr.write(
      `bun run ci, its gate-plan and its install run before any install, so they must load with no dependencies. One did not:\n${entry.stderr.split("\n").slice(0, 6).join("\n")}\nKeep ci/src/cli.ts, ci/src/commands/gate-plan.ts and ci/src/commands/install.ts to node: modules and dependency-free modules.\n`,
    );
    process.exit(1);
  }
  process.stdout.write(
    "The gate's planner, the journey declarations and bun run ci's pre-install commands load with no dependencies.\n",
  );
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
