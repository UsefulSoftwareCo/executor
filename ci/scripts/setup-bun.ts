import { spawnSync } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { checkedPinned, fetchPinned } from "../src/implementation/pinned-fetch.ts";
import {
  bunArchivePath,
  bunFromArchive,
  bunPlatformOf,
  bunUrlOf,
  readBunPin,
} from "../src/implementation/bun-pin.ts";

const { values } = parseArgs({
  options: {
    archives: { type: "string" },
    into: { type: "string" },
    "no-fetch": { type: "boolean", default: false },
    "print-archive": { type: "boolean", default: false },
  },
});
const usage =
  "Usage: node ci/scripts/setup-bun.ts --archives <directory> --into <directory> [--no-fetch]\n       node ci/scripts/setup-bun.ts --print-archive";
const fail = (message: string): never => {
  process.stderr.write(`setup-bun: ${message}\n`);
  process.exit(1);
};
const hasAvx2 = () => {
  if (process.platform !== "linux" || process.arch !== "x64") return true;
  return /^flags\s*:.*\bavx2\b/mu.test(readFileSync("/proc/cpuinfo", "utf8"));
};
const pin = await readBunPin();
const asset = pin.assets[bunPlatformOf(process.platform, process.arch, hasAvx2())];
if (values["print-archive"]) {
  process.stdout.write(`${asset.name}-${asset.sha256}\n`);
  process.exit(0);
}
const archives = values.archives ?? fail(`--archives <directory> is required.\n${usage}`);
const into = values.into ?? fail(`--into <directory> is required.\n${usage}`);
const offline = values["no-fetch"];
if (offline)
  globalThis.fetch = (input) =>
    Promise.reject(new Error(`setup-bun: --no-fetch, yet something fetched ${String(input)}`));

const started = performance.now();
const file = bunArchivePath(archives, pin, asset);
const url = bunUrlOf(pin, asset);
const cached = await readFile(file).then(
  (bytes) => new Uint8Array(bytes),
  () => undefined,
);
if (cached === undefined && offline)
  fail(`the cache restored for this pin holds no ${file}, and --no-fetch forbids fetching ${url}`);
let source: string;
let archive: Uint8Array;
if (cached !== undefined) {
  archive = checkedPinned(cached, { url, sha256: asset.sha256 }, file);
  source = `from ${file}`;
} else {
  const fetched = await fetchPinned(
    { url, sha256: asset.sha256 },
    { attempts: 3, attemptMs: 60_000, log: (line) => process.stdout.write(`setup-bun: ${line}\n`) },
  );
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.partial`, fetched.bytes);
  await rename(`${file}.partial`, file);
  archive = fetched.bytes;
  source = `fetched from ${url} on attempt ${fetched.attempt}`;
}
const binary = bunFromArchive(archive);
const bin = join(into, "bin");
await mkdir(bin, { recursive: true });
const target = join(bin, binary.name);
await writeFile(`${target}.partial`, binary.bytes, { mode: 0o755 });
await chmod(`${target}.partial`, 0o755);
await rename(`${target}.partial`, target);
// external: bunx is Bun itself run under that name, as Bun's installer leaves it.
const bunx = join(bin, binary.name === "bun.exe" ? "bunx.exe" : "bunx");
await rm(bunx, { force: true });
if (binary.name === "bun.exe") await copyFile(target, bunx);
else await symlink(binary.name, bunx);
const version = spawnSync(target, ["--version"], { encoding: "utf8" });
if (version.status !== 0 || version.stdout.trim() !== pin.version)
  fail(`${target} --version printed ${JSON.stringify(version.stdout.trim())}, not ${pin.version}`);
process.stdout.write(
  `setup-bun: Bun ${pin.version} (${asset.name}, SHA-256 ${asset.sha256.slice(0, 12)}) ${source}, installed in ${bin} in ${Math.round(performance.now() - started)} ms\n`,
);
