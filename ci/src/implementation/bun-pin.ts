import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";

export type BunAsset = { readonly name: string; readonly sha256: string };

export const bunPlatforms = [
  "linux-x64",
  "linux-x64-baseline",
  "linux-arm64",
  "darwin-arm64",
  "darwin-x64",
  "win32-x64",
] as const;
export type BunPlatform = (typeof bunPlatforms)[number];

export type BunPin = {
  readonly version: string;
  readonly repository: string;
  readonly release: string;
  readonly assets: Readonly<Record<BunPlatform, BunAsset>>;
};

export const bunPinFile = join(import.meta.dirname, "..", "contracts", "bun.json");

const isAsset = (value: unknown): value is BunAsset =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as BunAsset).name === "string" &&
  (value as BunAsset).name.endsWith(".zip") &&
  /^[0-9a-f]{64}$/u.test(String((value as BunAsset).sha256));

export const parseBunPin = (text: string): BunPin => {
  const pin: unknown = JSON.parse(text);
  const candidate = pin as BunPin;
  if (
    typeof pin !== "object" ||
    pin === null ||
    typeof candidate.version !== "string" ||
    !/^\d+\.\d+\.\d+$/u.test(candidate.version) ||
    typeof candidate.repository !== "string" ||
    candidate.release !== `bun-v${candidate.version}` ||
    bunPlatforms.some((platform) => !isAsset(candidate.assets?.[platform]))
  )
    throw new Error(
      `bun.json: expected a version, a repository, the release bun-v<version> and an archive for each of ${bunPlatforms.join(", ")}`,
    );
  return candidate;
};

export const readBunPin = async (file = bunPinFile) => parseBunPin(await readFile(file, "utf8"));

// external: Bun's x64 builds need AVX2; its installer gives a CPU without it the baseline build.
export const bunPlatformOf = (platform: string, arch: string, hasAvx2: boolean): BunPlatform => {
  const name = `${platform}-${arch}`;
  if (name === "linux-x64") return hasAvx2 ? "linux-x64" : "linux-x64-baseline";
  if ((bunPlatforms as ReadonlyArray<string>).includes(name) && name !== "linux-x64-baseline")
    return name as BunPlatform;
  throw new Error(`No pinned Bun for ${name}`);
};

export const bunUrlOf = (pin: BunPin, asset: BunAsset) =>
  `https://github.com/${pin.repository}/releases/download/${pin.release}/${asset.name}`;

export const bunArchivePath = (archives: string, pin: BunPin, asset: BunAsset) =>
  join(archives, pin.release, asset.name);

export const bunFromArchive = (
  zip: Uint8Array,
): { readonly name: string; readonly bytes: Buffer } => {
  const data = Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let at = data.length - 22; at >= Math.max(0, data.length - 65_557); at--)
    if (data.readUInt32LE(at) === 0x06054b50) {
      end = at;
      break;
    }
  if (end < 0) throw new Error("The Bun archive has no zip directory");
  const entries = data.readUInt16LE(end + 10);
  let at = data.readUInt32LE(end + 16);
  for (let index = 0; index < entries; index++) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new Error("The Bun archive's directory is cut");
    const method = data.readUInt16LE(at + 10);
    const compressed = data.readUInt32LE(at + 20);
    const size = data.readUInt32LE(at + 24);
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    const local = data.readUInt32LE(at + 42);
    const name = data.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    const base = name.slice(name.lastIndexOf("/") + 1);
    if (base !== "bun" && base !== "bun.exe") continue;
    if (data.readUInt32LE(local) !== 0x04034b50) throw new Error(`${name}: no local header`);
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const stored = data.subarray(start, start + compressed);
    const bytes =
      method === 0 ? Buffer.from(stored) : method === 8 ? inflateRawSync(stored) : undefined;
    if (bytes === undefined) throw new Error(`${name}: zip method ${method} is not read here`);
    if (bytes.length !== size) throw new Error(`${name}: ${bytes.length} bytes, not ${size}`);
    return { name: base, bytes };
  }
  throw new Error("The Bun archive holds no bun executable");
};
