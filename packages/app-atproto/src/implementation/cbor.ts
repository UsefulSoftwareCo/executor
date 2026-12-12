import { compareBytes, concat, equalBytes, fromUtf8, utf8 } from "./bytes.ts";
import { Cid } from "./cid.ts";

export type Ipld =
  | null
  | boolean
  | number
  | string
  | Uint8Array
  | Cid
  | ReadonlyArray<Ipld>
  | { readonly [key: string]: Ipld };

const cidTag = 42;

const head = (major: number, value: number): Uint8Array => {
  if (value < 24) return Uint8Array.of((major << 5) | value);
  if (value < 0x100) return Uint8Array.of((major << 5) | 24, value);
  if (value < 0x10000) return Uint8Array.of((major << 5) | 25, value >> 8, value & 255);
  if (value < 0x100000000) {
    const out = new Uint8Array(5);
    out[0] = (major << 5) | 26;
    new DataView(out.buffer).setUint32(1, value);
    return out;
  }
  const out = new Uint8Array(9);
  out[0] = (major << 5) | 27;
  new DataView(out.buffer).setBigUint64(1, BigInt(value));
  return out;
};

export class CborError extends Error {}

const encodeValue = (value: Ipld, parts: Array<Uint8Array>): void => {
  if (value === null) parts.push(Uint8Array.of(0xf6));
  else if (value === true) parts.push(Uint8Array.of(0xf5));
  else if (value === false) parts.push(Uint8Array.of(0xf4));
  else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new CborError("Only safe integers are allowed");
    parts.push(value >= 0 ? head(0, value) : head(1, -1 - value));
  } else if (typeof value === "string") {
    const bytes = utf8(value);
    parts.push(head(3, bytes.length), bytes);
  } else if (value instanceof Uint8Array) parts.push(head(2, value.length), value);
  else if (value instanceof Cid) {
    const bytes = concat(Uint8Array.of(0), value.bytes);
    parts.push(head(6, cidTag), head(2, bytes.length), bytes);
  } else if (Array.isArray(value)) {
    parts.push(head(4, value.length));
    for (const item of value as ReadonlyArray<Ipld>) encodeValue(item, parts);
  } else {
    const entries = Object.entries(value as { readonly [key: string]: Ipld })
      .map(([key, item]) => ({ key: utf8(key), item }))
      .sort((left, right) =>
        left.key.length === right.key.length
          ? compareBytes(left.key, right.key)
          : left.key.length - right.key.length,
      );
    parts.push(head(5, entries.length));
    for (const entry of entries) {
      parts.push(head(3, entry.key.length), entry.key);
      encodeValue(entry.item, parts);
    }
  }
};

export const encodeCbor = (value: Ipld): Uint8Array => {
  const parts: Array<Uint8Array> = [];
  encodeValue(value, parts);
  return concat(...parts);
};

const maxDepth = 64;

class Reader {
  offset = 0;
  readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  byte(): number {
    const value = this.bytes[this.offset];
    if (value === undefined) throw new CborError("Unexpected end of input");
    this.offset++;
    return value;
  }
  take(length: number): Uint8Array {
    if (this.offset + length > this.bytes.length) throw new CborError("Unexpected end of input");
    const out = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }
  argument(info: number): number {
    if (info < 24) return info;
    const view = (length: number) => {
      const slice = this.take(length);
      return new DataView(slice.buffer, slice.byteOffset, slice.byteLength);
    };
    if (info === 24) return this.byte();
    if (info === 25) return view(2).getUint16(0);
    if (info === 26) return view(4).getUint32(0);
    if (info === 27) {
      const value = view(8).getBigUint64(0);
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new CborError("Integer too large");
      return Number(value);
    }
    throw new CborError("Indefinite lengths are not allowed");
  }
  value(depth: number): Ipld {
    if (depth > maxDepth) throw new CborError("Nesting too deep");
    const initial = this.byte();
    const major = initial >> 5;
    const info = initial & 31;
    switch (major) {
      case 0:
        return this.argument(info);
      case 1:
        return -1 - this.argument(info);
      case 2:
        return Uint8Array.from(this.take(this.argument(info)));
      case 3: {
        const text = fromUtf8(this.take(this.argument(info)));
        if (text === undefined) throw new CborError("Invalid UTF-8");
        return text;
      }
      case 4: {
        const length = this.argument(info);
        const items: Array<Ipld> = [];
        for (let index = 0; index < length; index++) items.push(this.value(depth + 1));
        return items;
      }
      case 5: {
        const length = this.argument(info);
        const out: Record<string, Ipld> = {};
        for (let index = 0; index < length; index++) {
          const key = this.value(depth + 1);
          if (typeof key !== "string") throw new CborError("Map keys must be strings");
          if (Object.hasOwn(out, key)) throw new CborError("Duplicate map key");
          out[key] = this.value(depth + 1);
        }
        return out;
      }
      case 6: {
        if (this.argument(info) !== cidTag) throw new CborError("Only CID tags are allowed");
        const bytes = this.value(depth + 1);
        if (!(bytes instanceof Uint8Array) || bytes[0] !== 0)
          throw new CborError("Invalid CID link");
        const cid = Cid.fromBytes(bytes.subarray(1));
        if (cid === undefined) throw new CborError("Unsupported CID");
        return cid;
      }
      case 7:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22) return null;
        throw new CborError("Floats and undefined are not allowed");
      default:
        throw new CborError("Unknown major type");
    }
  }
}

export const decodeCbor = (bytes: Uint8Array): Ipld => {
  const reader = new Reader(bytes);
  const value = reader.value(0);
  if (reader.offset !== bytes.length) throw new CborError("Trailing bytes");
  if (!equalBytes(encodeCbor(value), bytes)) throw new CborError("Encoding is not canonical");
  return value;
};

const readCborString = (reader: Reader): string => {
  const initial = reader.byte();
  if (initial >> 5 !== 3) throw new CborError("Expected text string");
  const text = fromUtf8(reader.take(reader.argument(initial & 31)));
  if (text === undefined) throw new CborError("Invalid UTF-8");
  return text;
};

const readCborBytesSlice = (reader: Reader): Uint8Array => {
  const initial = reader.byte();
  if (initial >> 5 !== 2) throw new CborError("Expected byte string");
  return reader.take(reader.argument(initial & 31));
};

export const extractBundleFileFromCbor = (
  bytes: Uint8Array,
  expectedFormat: string,
  targetPath: string,
): Uint8Array | undefined => {
  const reader = new Reader(bytes);
  const initial = reader.byte();
  if (initial >> 5 !== 5) throw new CborError("Expected bundle map");
  const topEntries = reader.argument(initial & 31);
  let format: string | undefined;
  let found: Uint8Array | undefined;
  let sawFiles = false;
  for (let index = 0; index < topEntries; index++) {
    const key = readCborString(reader);
    if (key === "format") {
      if (format !== undefined) throw new CborError("Duplicate format key");
      format = readCborString(reader);
      if (format !== expectedFormat) throw new CborError("Unexpected bundle format");
    } else if (key === "files") {
      if (sawFiles) throw new CborError("Duplicate files key");
      sawFiles = true;
      const listInitial = reader.byte();
      if (listInitial >> 5 !== 4) throw new CborError("Expected files array");
      const count = reader.argument(listInitial & 31);
      for (let item = 0; item < count; item++) {
        const entryInitial = reader.byte();
        if (entryInitial >> 5 !== 5) throw new CborError("Expected file entry map");
        const fields = reader.argument(entryInitial & 31);
        let entryPath: string | undefined;
        let entrySlice: Uint8Array | undefined;
        for (let field = 0; field < fields; field++) {
          const fieldKey = readCborString(reader);
          if (fieldKey === "path") {
            if (entryPath !== undefined) throw new CborError("Duplicate path key");
            entryPath = readCborString(reader);
          } else if (fieldKey === "bytes") {
            if (entrySlice !== undefined) throw new CborError("Duplicate bytes key");
            entrySlice = readCborBytesSlice(reader);
          } else {
            reader.value(2);
          }
        }
        if (entryPath === undefined || entrySlice === undefined)
          throw new CborError("Invalid bundle entry");
        if (entryPath === targetPath && found === undefined) {
          found = Uint8Array.from(entrySlice);
        }
      }
    } else {
      reader.value(1);
    }
  }
  if (reader.offset !== bytes.length) throw new CborError("Trailing bytes");
  if (format !== expectedFormat || !sawFiles) throw new CborError("Invalid bundle structure");
  return found;
};
