import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export type WorkerdAsset = { readonly name: string; readonly sha256: string };

export type WorkerdPin = {
  readonly repository: string;
  readonly release: string;
  readonly assets: { readonly "linux-64": WorkerdAsset; readonly "linux-arm64": WorkerdAsset };
};

export const archivesVariable = "EXECUTOR_WORKERD_ARCHIVES";

const isAsset = (value: unknown): value is WorkerdAsset =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as WorkerdAsset).name === "string" &&
  /^[0-9a-f]{64}$/u.test(String((value as WorkerdAsset).sha256));

export const parseWorkerdPin = (text: string): WorkerdPin => {
  const pin: unknown = JSON.parse(text);
  const candidate = pin as WorkerdPin;
  if (
    typeof pin !== "object" ||
    pin === null ||
    typeof candidate.repository !== "string" ||
    typeof candidate.release !== "string" ||
    !isAsset(candidate.assets?.["linux-64"]) ||
    !isAsset(candidate.assets?.["linux-arm64"])
  )
    throw new Error("workerd.json: expected a repository, a release and both linux assets");
  return candidate;
};

export const readWorkerdPin = async (file: string) => parseWorkerdPin(await readFile(file, "utf8"));

export const workerdAssetOf = (pin: WorkerdPin, arch: string): WorkerdAsset => {
  if (arch === "x64") return pin.assets["linux-64"];
  if (arch === "arm64") return pin.assets["linux-arm64"];
  throw new Error(`No pinned workerd for architecture ${arch}`);
};

export const workerdUrlOf = (pin: WorkerdPin, asset: WorkerdAsset) =>
  `https://github.com/${pin.repository}/releases/download/${pin.release}/${asset.name}`;

export const workerdArchivePath = (archives: string, pin: WorkerdPin, asset: WorkerdAsset) =>
  join(archives, pin.release, asset.name);

export const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export const checkedWorkerdArchive = (bytes: Uint8Array, asset: WorkerdAsset, from: string) => {
  const digest = sha256Of(bytes);
  if (digest !== asset.sha256)
    throw new Error(`${from} has SHA-256 ${digest}; workerd.json pins ${asset.sha256}`);
  return bytes;
};

export const workerdFromArchives = async (archives: string, pin: WorkerdPin, arch: string) => {
  const asset = workerdAssetOf(pin, arch);
  const file = workerdArchivePath(archives, pin, asset);
  const bytes = await readFile(file).catch((error: NodeJS.ErrnoException) => {
    throw new Error(
      `${archivesVariable} names ${archives}, but ${file} cannot be read (${error.code ?? error.message}); fill it with \`node apps/hosted/self-host/scripts/fetch-workerd.ts ${archives}\`, or unset ${archivesVariable} to download it from ${workerdUrlOf(pin, asset)}`,
    );
  });
  return checkedWorkerdArchive(new Uint8Array(bytes), asset, file);
};
