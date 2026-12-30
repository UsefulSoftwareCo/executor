import { Effect, Option, Schema } from "effect";
import { fromBase64, toBase64 } from "./bytes.ts";
import { decodeCbor, encodeCbor, type Ipld } from "./cbor.ts";
import { Cid, cidFor } from "./cid.ts";
import { verifySignature, type SigningKey } from "./keys.ts";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue };

export class RecordEncodingError extends Schema.TaggedError<RecordEncodingError>()(
  "RecordEncodingError",
  {},
) {}

const isObject = (value: unknown): value is { readonly [key: string]: unknown } =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Uint8Array);

const toIpldValue = (value: unknown): Ipld | undefined => {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : undefined;
  if (Array.isArray(value)) {
    const items: Array<Ipld> = [];
    for (const item of value) {
      const converted = toIpldValue(item);
      if (converted === undefined) return undefined;
      items.push(converted);
    }
    return items;
  }
  if (!isObject(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === "$link")
    return typeof value.$link === "string" ? Cid.parse(value.$link) : undefined;
  if (keys.length === 1 && keys[0] === "$bytes")
    return typeof value.$bytes === "string" ? fromBase64(value.$bytes) : undefined;
  const out: Record<string, Ipld> = {};
  for (const key of keys) {
    if (value[key] === undefined) continue;
    const converted = toIpldValue(value[key]);
    if (converted === undefined) return undefined;
    out[key] = converted;
  }
  return out;
};

/** https://atproto.com/specs/data-model#json-representation */
export const toIpld = (value: unknown): Effect.Effect<Ipld, RecordEncodingError> => {
  const converted = toIpldValue(value);
  return converted === undefined
    ? Effect.fail(new RecordEncodingError())
    : Effect.succeed(converted);
};

export const toJson = (value: Ipld): JsonValue => {
  if (value instanceof Cid) return { $link: value.toString() };
  if (value instanceof Uint8Array) return { $bytes: toBase64(value, false) };
  if (Array.isArray(value)) return (value as ReadonlyArray<Ipld>).map(toJson);
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as { readonly [key: string]: Ipld }).map(([key, item]) => [
        key,
        toJson(item),
      ]),
    );
  return value as JsonValue;
};

export const encodeRecord = (value: unknown) =>
  toIpld(value).pipe(
    Effect.flatMap((ipld) =>
      Effect.try({ try: () => encodeCbor(ipld), catch: () => new RecordEncodingError() }),
    ),
  );

export const decodeRecord = (bytes: Uint8Array) =>
  Effect.try({ try: () => toJson(decodeCbor(bytes)), catch: () => new RecordEncodingError() });

export interface StoredRecordBytes {
  readonly value: JsonValue;
  readonly bytes: Uint8Array;
  readonly cid: Cid;
}

const withoutSig = (value: { readonly [key: string]: unknown }) => {
  const { sig: _sig, ...unsigned } = value;
  return unsigned;
};

export const signRecord = (key: SigningKey, record: { readonly [key: string]: unknown }) =>
  Effect.gen(function* () {
    const unsigned = withoutSig(record);
    const signature = yield* key.sign(yield* encodeRecord(unsigned));
    const value = { ...unsigned, sig: { $bytes: toBase64(signature, false) } };
    const bytes = yield* encodeRecord(value);
    const decoded = yield* decodeRecord(bytes);
    return {
      value: decoded,
      bytes,
      cid: yield* cidFor("dagCbor", bytes),
    } satisfies StoredRecordBytes;
  });

export const verifyRecordSignature = (
  publicKeys: ReadonlyArray<Uint8Array>,
  value: { readonly [key: string]: unknown },
) =>
  Effect.gen(function* () {
    const sig = value.sig;
    if (!isObject(sig) || typeof sig.$bytes !== "string") return false;
    const signature = fromBase64(sig.$bytes);
    if (signature === undefined) return false;
    const unsigned = yield* encodeRecord(withoutSig(value)).pipe(Effect.option);
    if (Option.isNone(unsigned)) return false;
    for (const key of publicKeys)
      if (yield* verifySignature(key, unsigned.value, signature)) return true;
    return false;
  });

export const recordCid = (value: unknown) =>
  encodeRecord(value).pipe(Effect.flatMap((bytes) => cidFor("dagCbor", bytes)));
