import { Effect } from "effect";
import { concat, equalBytes, fromBase32, sha256, toBase32, toBase64 } from "./bytes.ts";

export const cidCodecs = { raw: 0x55, dagCbor: 0x71 } as const;
export type CidCodec = keyof typeof cidCodecs;
const sha256Code = 0x12;
const digestLength = 32;

export class Cid {
  readonly bytes: Uint8Array;
  readonly codec: CidCodec;
  readonly digest: Uint8Array;
  private constructor(bytes: Uint8Array, codec: CidCodec) {
    this.bytes = bytes;
    this.codec = codec;
    this.digest = bytes.subarray(4);
  }
  static fromDigest(codec: CidCodec, digest: Uint8Array): Cid {
    return new Cid(
      concat(Uint8Array.of(1, cidCodecs[codec], sha256Code, digestLength), digest),
      codec,
    );
  }
  static fromBytes(bytes: Uint8Array): Cid | undefined {
    if (bytes.length !== 4 + digestLength) return undefined;
    if (bytes[0] !== 1 || bytes[2] !== sha256Code || bytes[3] !== digestLength) return undefined;
    const codec =
      bytes[1] === cidCodecs.raw ? "raw" : bytes[1] === cidCodecs.dagCbor ? "dagCbor" : undefined;
    return codec === undefined ? undefined : new Cid(Uint8Array.from(bytes), codec);
  }
  static parse(text: string): Cid | undefined {
    if (!text.startsWith("b")) return undefined;
    const bytes = fromBase32(text.slice(1));
    return bytes === undefined ? undefined : Cid.fromBytes(bytes);
  }
  toString(): string {
    return `b${toBase32(this.bytes)}`;
  }
  equals(other: Cid): boolean {
    return equalBytes(this.bytes, other.bytes);
  }
  integrity(): string {
    return `sha256-${toBase64(this.digest)}`;
  }
}

export const cidFor = (codec: CidCodec, bytes: Uint8Array) =>
  sha256(bytes).pipe(Effect.map((digest) => Cid.fromDigest(codec, digest)));

export const verifyCid = (cid: Cid, bytes: Uint8Array) =>
  cidFor(cid.codec, bytes).pipe(Effect.map((actual) => actual.equals(cid)));
