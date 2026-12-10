import { Effect, Redacted } from "effect";
import { concat, fromBase58, fromBase64, toBase58, utf8 } from "./bytes.ts";

const ed25519 = { name: "Ed25519" } as const;
const ed25519Multicodec = Uint8Array.of(0xed, 0x01);
const pkcs8Prefix = Uint8Array.of(
  0x30,
  0x2e,
  0x02,
  0x01,
  0x00,
  0x30,
  0x05,
  0x06,
  0x03,
  0x2b,
  0x65,
  0x70,
  0x04,
  0x22,
  0x04,
  0x20,
);

export interface SigningKey {
  readonly publicKey: Uint8Array;
  readonly multikey: string;
  readonly sign: (bytes: Uint8Array) => Effect.Effect<Uint8Array>;
}

export const multikeyFor = (publicKey: Uint8Array) =>
  `z${toBase58(concat(ed25519Multicodec, publicKey))}`;

export const publicKeyFromMultikey = (multikey: string): Uint8Array | undefined => {
  if (!multikey.startsWith("z")) return undefined;
  const bytes = fromBase58(multikey.slice(1));
  if (bytes === undefined || bytes.length !== 34) return undefined;
  if (bytes[0] !== 0xed || bytes[1] !== 0x01) return undefined;
  return bytes.subarray(2);
};

const fromSeed = (seed: Uint8Array) =>
  Effect.promise(async () => {
    const privateKey = await crypto.subtle.importKey(
      "pkcs8",
      concat(pkcs8Prefix, seed),
      ed25519,
      true,
      ["sign"],
    );
    const jwk = await crypto.subtle.exportKey("jwk", privateKey);
    const publicKey = jwk.x === undefined ? undefined : fromBase64(jwk.x);
    if (publicKey === undefined || publicKey.length !== 32)
      throw new Error("external: WebCrypto returned no Ed25519 public key");
    return { privateKey, publicKey };
  }).pipe(
    Effect.map(({ privateKey, publicKey }): SigningKey => ({
      publicKey,
      multikey: multikeyFor(publicKey),
      sign: (bytes) =>
        Effect.promise(() => crypto.subtle.sign(ed25519, privateKey, new Uint8Array(bytes))).pipe(
          Effect.map((signature) => new Uint8Array(signature)),
        ),
    })),
  );

export const deriveSigningKey = (secret: Redacted.Redacted<string>, purpose: string) =>
  Effect.promise(async () => {
    const material = await crypto.subtle.importKey(
      "raw",
      utf8(Redacted.value(secret)),
      "HKDF",
      false,
      ["deriveBits"],
    );
    return new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: utf8("executor.atproto.signing-key"),
          info: utf8(purpose),
        },
        material,
        256,
      ),
    );
  }).pipe(Effect.flatMap(fromSeed));

export const generateSigningKey = Effect.sync(() =>
  crypto.getRandomValues(new Uint8Array(32)),
).pipe(Effect.flatMap(fromSeed));

export const verifySignature = (publicKey: Uint8Array, bytes: Uint8Array, signature: Uint8Array) =>
  Effect.tryPromise(async () => {
    const key = await crypto.subtle.importKey("raw", new Uint8Array(publicKey), ed25519, false, [
      "verify",
    ]);
    return crypto.subtle.verify(ed25519, key, new Uint8Array(signature), new Uint8Array(bytes));
  }).pipe(Effect.orElseSucceed(() => false));
