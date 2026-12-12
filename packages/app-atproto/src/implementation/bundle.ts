import { Effect, Schema } from "effect";
import type { SourceFile } from "@executor-js/sdk/core";
import { compareBytes, fromBase64, utf8 } from "./bytes.ts";
import { decodeCbor, encodeCbor, extractBundleFileFromCbor } from "./cbor.ts";
import { Cid, cidFor } from "./cid.ts";

export const bundleFormat = "executor.bundle/1";
export const previewFormat = "executor.preview/1";

export interface BundleFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface PackedBundle {
  readonly bytes: Uint8Array;
  readonly cid: Cid;
  readonly integrity: string;
}

export class BundleError extends Schema.TaggedError<BundleError>()("BundleError", {
  reason: Schema.Literals(["duplicate-path", "invalid-format", "integrity-mismatch"]),
}) {}

export const packBundle = (files: ReadonlyArray<BundleFile>, format: string = bundleFormat) =>
  Effect.gen(function* () {
    const sorted = files
      .map((file) => ({ key: utf8(file.path), file }))
      .sort((left, right) => compareBytes(left.key, right.key));
    if (new Set(files.map((file) => file.path)).size !== files.length)
      return yield* new BundleError({ reason: "duplicate-path" });
    const bytes = encodeCbor({
      format,
      files: sorted.map(({ file }) => ({ path: file.path, bytes: file.bytes })),
    });
    const cid = yield* cidFor("raw", bytes);
    return { bytes, cid, integrity: cid.integrity() } satisfies PackedBundle;
  });

export const unpackBundle = (bytes: Uint8Array, format: string = bundleFormat) =>
  Effect.gen(function* () {
    const decoded = yield* Effect.try({
      try: () => decodeCbor(bytes),
      catch: () => new BundleError({ reason: "invalid-format" }),
    });
    if (
      decoded === null ||
      typeof decoded !== "object" ||
      Array.isArray(decoded) ||
      decoded instanceof Uint8Array ||
      decoded instanceof Cid
    )
      return yield* new BundleError({ reason: "invalid-format" });
    const record = decoded as { readonly format?: unknown; readonly files?: unknown };
    if (record.format !== format || !Array.isArray(record.files))
      return yield* new BundleError({ reason: "invalid-format" });
    const files: Array<BundleFile> = [];
    for (const entry of record.files as ReadonlyArray<unknown>) {
      const file = entry as { readonly path?: unknown; readonly bytes?: unknown };
      if (typeof file.path !== "string" || !(file.bytes instanceof Uint8Array))
        return yield* new BundleError({ reason: "invalid-format" });
      files.push({ path: file.path, bytes: file.bytes });
    }
    return files;
  });

export const readBundleFile = (
  bytes: Uint8Array,
  path: string,
  format: string = bundleFormat,
): Effect.Effect<Uint8Array | undefined, BundleError> =>
  Effect.try({
    try: () => extractBundleFileFromCbor(bytes, format, path),
    catch: () => new BundleError({ reason: "invalid-format" }),
  });

export const verifyBundle = (bytes: Uint8Array, cid: Cid, integrity: string) =>
  Effect.gen(function* () {
    const actual = yield* cidFor(cid.codec, bytes);
    if (!actual.equals(cid) || actual.integrity() !== integrity)
      return yield* new BundleError({ reason: "integrity-mismatch" });
  });

export const sourceFileBytes = (
  file: SourceFile,
  stored: (path: string) => Effect.Effect<Uint8Array, BundleError>,
): Effect.Effect<Uint8Array, BundleError> => {
  if ("object" in file) return stored(file.path);
  if (!("encoding" in file)) return Effect.succeed(utf8(file.content));
  const bytes = fromBase64(file.content);
  return bytes === undefined
    ? Effect.fail(new BundleError({ reason: "invalid-format" }))
    : Effect.succeed(bytes);
};
