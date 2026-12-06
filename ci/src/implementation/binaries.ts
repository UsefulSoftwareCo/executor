import { Effect, FileSystem, Option, Path } from "effect";
import type { Target } from "./targets.ts";

export type Native =
  | { readonly format: "elf"; readonly machine: "x86-64" | "aarch64" | "other" }
  | { readonly format: "mach-o"; readonly machines: ReadonlyArray<"x86_64" | "arm64" | "other"> }
  | { readonly format: "pe"; readonly machine: "x86-64" | "arm64" | "i386" | "other" };

const machO = (cpu: number) =>
  cpu === 0x01000007 ? "x86_64" : cpu === 0x0100000c ? "arm64" : "other";

export const identify = (bytes: Uint8Array): Native | undefined => {
  if (bytes.byteLength < 64) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, false) === 0x7f454c46) {
    const machine = view.getUint16(18, view.getUint8(5) === 1);
    return {
      format: "elf",
      machine: machine === 0x3e ? "x86-64" : machine === 0xb7 ? "aarch64" : "other",
    };
  }
  const magic = view.getUint32(0, false);
  if (magic === 0xcffaedfe || magic === 0xcefaedfe)
    return { format: "mach-o", machines: [machO(view.getUint32(4, true))] };
  if (magic === 0xcafebabe) {
    const count = view.getUint32(4, false);
    if (count === 0 || count > 8 || 8 + count * 20 > bytes.byteLength) return undefined;
    const machines = Array.from({ length: count }, (_, index) =>
      machO(view.getUint32(8 + index * 20, false)),
    );
    return { format: "mach-o", machines };
  }
  if (view.getUint16(0, false) === 0x4d5a) {
    const offset = view.getUint32(0x3c, true);
    if (offset + 6 > bytes.byteLength || view.getUint32(offset, false) !== 0x50450000)
      return undefined;
    const machine = view.getUint16(offset + 4, true);
    return {
      format: "pe",
      machine:
        machine === 0x8664
          ? "x86-64"
          : machine === 0xaa64
            ? "arm64"
            : machine === 0x14c
              ? "i386"
              : "other",
    };
  }
  return undefined;
};

export const matchesTarget = (native: Native, target: Target) => {
  switch (native.format) {
    case "elf":
      return (
        target.platform === "linux" &&
        native.machine === (target.arch === "x64" ? "x86-64" : "aarch64")
      );
    case "mach-o":
      return (
        target.platform === "darwin" &&
        native.machines.includes(target.arch === "x64" ? "x86_64" : "arm64")
      );
    case "pe":
      return target.platform === "win32" && native.machine === "x86-64";
  }
};

export const describeNative = (native: Native) =>
  native.format === "mach-o"
    ? `mach-o ${native.machines.join("+")}`
    : `${native.format} ${native.machine}`;

export const multiPlatformPrebuild = (relative: string) =>
  /(^|\/)node_modules\/bare-[a-z0-9-]+\/prebuilds\/[a-z0-9-]+\/[^/]+\.bare$/u.test(relative);

export interface NativeScan {
  readonly natives: number;
  readonly foreign: ReadonlyArray<string>;
  readonly byFormat: Readonly<Record<string, number>>;
}

export const scanNatives = (
  directory: string,
  target: Target,
  allowed: (relative: string, native: Native) => boolean = multiPlatformPrebuild,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const foreign: Array<string> = [];
    const byFormat: Record<string, number> = {};
    let natives = 0;
    const single = (yield* fs.stat(directory)).type === "File";
    const relatives = single
      ? [path.basename(directory)]
      : (yield* fs.readDirectory(directory, { recursive: true })).toSorted();
    for (const relative of relatives) {
      const file = single ? directory : path.join(directory, relative);
      if (Option.isSome(yield* fs.readLink(file).pipe(Effect.option))) continue;
      const info = yield* fs.stat(file);
      if (info.type !== "File" || Number(info.size) < 64) continue;
      const handle = yield* Effect.scoped(
        Effect.gen(function* () {
          const opened = yield* fs.open(file, { flag: "r" });
          const head = new Uint8Array(4096);
          const read = yield* opened.read(head);
          return head.subarray(0, Number(read));
        }),
      );
      const native = identify(handle);
      if (native === undefined) continue;
      natives += 1;
      const label = describeNative(native);
      byFormat[label] = (byFormat[label] ?? 0) + 1;
      if (!matchesTarget(native, target) && !allowed(relative.split(path.sep).join("/"), native))
        foreign.push(`${relative} (${label})`);
    }
    return { natives, foreign, byFormat } satisfies NativeScan;
  });
