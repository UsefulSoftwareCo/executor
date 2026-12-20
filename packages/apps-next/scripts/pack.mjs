import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Stage the package (scripts/stage.mjs) and pack it with `npm pack`, into `destination`. This is
 * the one way the package is packed: a publish packs and publishes it, and the e2e suite's
 * registry serves the same tarball as the checkout's `apps` 2.
 */
export const packApps = (destination) => {
  execFileSync("node", [join(root, "scripts/stage.mjs")], { stdio: "inherit" });
  const [pack] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--pack-destination", destination], {
      cwd: join(root, "dist"),
      encoding: "utf8",
    }),
  );
  return { ...pack, path: join(destination, pack.filename), staged: join(root, "dist") };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = process.argv[2];
  if (target === undefined) throw new Error("Usage: node scripts/pack.mjs <tarball to write>");
  const packs = await mkdtemp(join(tmpdir(), "apps-pack-"));
  try {
    const pack = packApps(packs);
    await mkdir(dirname(resolve(target)), { recursive: true });
    await copyFile(pack.path, resolve(target));
    console.log(`Packed apps ${pack.version}: ${pack.entryCount} files, shasum ${pack.shasum}`);
  } finally {
    await rm(packs, { recursive: true, force: true });
  }
}
