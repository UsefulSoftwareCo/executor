#!/usr/bin/env bun
/**
 * Fails unless a folder holds every desktop file a release needs, and each
 * update manifest names this version and matches its files.
 *
 * electron-builder exits 0 when a target fails to build (v1.6.9 to v1.6.11
 * shipped without the Linux app that way), so its exit code proves nothing.
 *
 * Usage: bun scripts/check-desktop-assets.ts <folder> <version> <leg>...
 * where a leg is mac-arm64, mac-x64, win-x64, linux-x64 or all.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const legs: Record<string, { manifest: string; files: ReadonlyArray<string> }> = {
  "mac-arm64": {
    manifest: "latest-mac-arm64.yml",
    files: ["executor-desktop-mac-arm64.zip", "executor-desktop-mac-arm64.dmg"],
  },
  "mac-x64": {
    manifest: "latest-mac-x64.yml",
    files: ["executor-desktop-mac-x64.zip", "executor-desktop-mac-x64.dmg"],
  },
  "win-x64": { manifest: "latest.yml", files: ["executor-desktop-win-x64.exe"] },
  "linux-x64": {
    manifest: "latest-linux.yml",
    files: ["executor-desktop-linux-x86_64.AppImage"],
  },
};

type Manifest = {
  readonly version?: string;
  readonly files?: ReadonlyArray<{ url: string; sha512: string; size: number }>;
};

export const checkDesktopAssets = (
  folder: string,
  version: string,
  wanted: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const problems: string[] = [];
  // The release job checks after the two mac manifests are merged into one.
  const merged = wanted.includes("all");
  const expected = new Map<string, string[]>();
  for (const name of merged ? Object.keys(legs) : wanted) {
    const leg = legs[name];
    if (!leg) throw new Error(`Unknown leg: ${name}`);
    const manifest = merged && name.startsWith("mac-") ? "latest-mac.yml" : leg.manifest;
    expected.set(manifest, [...(expected.get(manifest) ?? []), ...leg.files]);
  }

  for (const [manifestName, files] of expected) {
    const path = join(folder, manifestName);
    if (!existsSync(path)) {
      problems.push(`${manifestName} is missing`);
      continue;
    }
    const manifest = Bun.YAML.parse(readFileSync(path, "utf8")) as Manifest;
    if (manifest.version !== version) {
      problems.push(`${manifestName} is for ${manifest.version}, not ${version}`);
    }
    const listed = manifest.files ?? [];
    for (const { url } of listed) {
      if (!files.includes(url)) problems.push(`${manifestName} names an unexpected file: ${url}`);
    }
    for (const file of files) {
      const entry = listed.find(({ url }) => url === file);
      if (!entry) problems.push(`${manifestName} does not list ${file}`);
      if (!existsSync(join(folder, file))) {
        problems.push(`${file} is missing`);
        continue;
      }
      const bytes = readFileSync(join(folder, file));
      const sha512 = createHash("sha512").update(bytes).digest("base64");
      if (entry && (entry.sha512 !== sha512 || entry.size !== bytes.length)) {
        problems.push(`${file} does not match ${manifestName}`);
      }
    }
  }
  return problems;
};

if (import.meta.main) {
  const [folder, version, ...wanted] = process.argv.slice(2);
  if (!folder || !version || wanted.length === 0) {
    throw new Error("Usage: check-desktop-assets.ts <folder> <version> <leg>...");
  }
  const problems = checkDesktopAssets(folder, version, wanted);
  for (const problem of problems) console.error(`::error::${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`Every desktop file for ${version} (${wanted.join(", ")}) is present and matches.`);
}
