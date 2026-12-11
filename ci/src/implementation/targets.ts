import { Schema } from "effect";
import { ProductId, type PlatformTarget } from "../contracts/products.ts";

export interface Target {
  readonly name: PlatformTarget;
  readonly platform: "darwin" | "linux" | "win32";
  readonly arch: "x64" | "arm64";
  readonly bun: string;
  readonly node: string;
  readonly electronArch: "x64" | "arm64";
  readonly desktopOs: "mac" | "linux" | "win";
  readonly executable: string;
  readonly elf: string | undefined;
}

export const targets: ReadonlyArray<Target> = [
  {
    name: "darwin-arm64",
    platform: "darwin",
    arch: "arm64",
    bun: "bun-darwin-arm64",
    node: "darwin-arm64",
    electronArch: "arm64",
    desktopOs: "mac",
    executable: "executor",
    elf: undefined,
  },
  {
    name: "darwin-x64",
    platform: "darwin",
    arch: "x64",
    bun: "bun-darwin-x64",
    node: "darwin-x64",
    electronArch: "x64",
    desktopOs: "mac",
    executable: "executor",
    elf: undefined,
  },
  {
    name: "linux-x64",
    platform: "linux",
    arch: "x64",
    bun: "bun-linux-x64",
    node: "linux-x64",
    electronArch: "x64",
    desktopOs: "linux",
    executable: "executor",
    elf: "x86-64",
  },
  {
    name: "linux-arm64",
    platform: "linux",
    arch: "arm64",
    bun: "bun-linux-arm64",
    node: "linux-arm64",
    electronArch: "arm64",
    desktopOs: "linux",
    executable: "executor",
    elf: "aarch64",
  },
  {
    name: "win32-x64",
    platform: "win32",
    arch: "x64",
    bun: "bun-windows-x64.exe",
    node: "win-x64",
    electronArch: "x64",
    desktopOs: "win",
    executable: "executor.exe",
    elf: undefined,
  },
];

export const target = (name: PlatformTarget): Target => {
  const found = targets.find((entry) => entry.name === name);
  if (found === undefined) throw new Error(`Unknown target ${name}`);
  return found;
};

export const imageArchitectures = ["linux-x64", "linux-arm64"] as const;
export type ImageArchitecture = (typeof imageArchitectures)[number];
export const dockerArch = (name: ImageArchitecture) => (name === "linux-x64" ? "amd64" : "arm64");

export const productId = (name: string, on?: string) =>
  Schema.decodeUnknownSync(ProductId)(on === undefined ? name : `${name}@${on}`);

export const notBuildInputs = [
  "!**/*.test.ts",
  "!**/*.test.tsx",
  "!**/*.test.mjs",
  "!**/*.spec.ts",
  "!**/test/**",
  "!**/tests/**",
  "!**/__snapshots__/**",
  "!**/node_modules/**",
  "!**/dist/**",
];

export const installInputs = [
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "patches/**",
  "**/package.json",
  "!apps/cli/package.json",
  "!**/node_modules/**",
];

export const pins = {
  node: "24.22.1",
  bunRuntimeRelease: "bun-runtime-1.4.4-78515460884d",
  goImage:
    "golang:1.27.2-bookworm@sha256:5cf287a799e6b94384bad13d16b14904c531f51ba65792237e122ce42b392f61",
  nodeImage:
    "node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c",
  debianImage:
    "debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e",
  distrolessImage:
    "gcr.io/distroless/cc-debian12@sha256:e5d81ddde149641e2a9ba55be4545bc125c67de07508b03ba4c22e6eb0ded5aa",
  wineImage:
    "electronuserland/builder:wine@sha256:f3a8d451994c881d0972e7b1846ee4d4fdc15eb41fc6b1f350b38cbf99ca90fe",
  sourceDateEpoch: "315532800",
} as const;
