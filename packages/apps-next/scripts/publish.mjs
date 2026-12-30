import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { packApps } from "./pack.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const mode = process.argv[2];
if (mode !== "--dry-run" && mode !== "--publish") {
  throw new Error("Usage: node scripts/publish.mjs --dry-run | --publish");
}
const dirty = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
if (dirty.trim() !== "") throw new Error("Publish from a clean checkout of main.");
const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

const packs = await mkdtemp(join(tmpdir(), "apps-pack-"));
try {
  const pack = packApps(packs);
  const staged = pack.staged;
  console.log(`Commit ${commit}`);
  console.log(`Packed ${pack.filename}: ${pack.entryCount} files, ${pack.size} bytes`);
  console.log(`integrity ${pack.integrity}`);
  console.log(`shasum ${pack.shasum}`);
  for (const file of pack.files) console.log(`  ${file.path}`);
  execFileSync("node", [join(root, "scripts/fresh-check.mjs"), pack.path], {
    stdio: "inherit",
  });
  const args = ["publish", "--tag", "next", ...(mode === "--dry-run" ? ["--dry-run"] : [])];
  execFileSync("npm", args, { cwd: staged, stdio: "inherit" });
} finally {
  await rm(packs, { recursive: true, force: true });
}
