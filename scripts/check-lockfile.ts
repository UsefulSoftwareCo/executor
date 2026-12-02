import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fix = "Run `bun install` and commit bun.lock.";

const drift = (checkout: string) => {
  const lockfile = join(checkout, "bun.lock");
  const committed = readFileSync(lockfile, "utf8");
  const install = spawnSync("bun", ["install", "--lockfile-only", "--offline"], {
    cwd: checkout,
    encoding: "utf8",
  });
  const written = readFileSync(lockfile, "utf8");
  if (written !== committed) writeFileSync(lockfile, committed);
  if (install.status !== 0) {
    process.stderr.write(install.stdout + install.stderr);
    console.error(
      `::error::\`bun install --lockfile-only --offline\` failed in ${checkout}, so bun.lock could not be checked. If a package.json names a package Bun has not cached, run \`bun install\` first.`,
    );
    process.exit(1);
  }
  if (written === committed) return [];
  const directory = mkdtempSync(join(tmpdir(), "check-lockfile-"));
  try {
    const after = join(directory, "bun.lock");
    writeFileSync(after, written);
    const result = spawnSync("git", ["diff", "--no-index", "--no-color", lockfile, after], {
      encoding: "utf8",
    });
    return result.stdout.split("\n").slice(4).filter(Boolean);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
};

const show = (lines: ReadonlyArray<string>) => {
  const shown = 40;
  console.error(lines.slice(0, shown).join("\n"));
  if (lines.length > shown) console.error(`… ${lines.length - shown} more lines`);
};

const diff = drift(".");
if (diff.length === 0) {
  console.log("bun.lock is what `bun install` writes.");
  process.exit(0);
}
show(diff);
console.error(
  `::error file=bun.lock::bun.lock is not what \`bun install\` writes (the diff above). A package.json changed without the lock, often a workspace package's version. ${fix}`,
);
process.exit(1);
