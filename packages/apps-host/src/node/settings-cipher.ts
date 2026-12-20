import { Data, Effect, Layer, Redacted, Result } from "effect";
import { Aead, Digest, Kdf, SecureRandom } from "effect/crypto";
import { Base64Url, Hex } from "effect/encoding";

const FORMAT = 1;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + NONCE_BYTES + TAG_BYTES;
const INFO = new TextEncoder().encode("executor apps-host settings");

const webCrypto = Layer.mergeAll(Aead.layerWebCrypto, Kdf.layerWebCrypto).pipe(
  Layer.provideMerge(SecureRandom.layerWebCrypto),
);

export class SettingsKeyInvalid extends Data.TaggedError("SettingsKeyInvalid") {}

export class SettingsValueInvalid extends Data.TaggedError("SettingsValueInvalid") {}

const deriveKey = (secret: Uint8Array | undefined) =>
  Effect.gen(function* () {
    if (secret === undefined) return yield* new SettingsKeyInvalid();
    const bytes = yield* (yield* Kdf.Kdf).derive(Kdf.hkdfSha256, secret, {
      salt: new Uint8Array(0),
      info: INFO,
      length: 32,
    });
    return yield* Aead.key(Aead.aes256Gcm, bytes);
  });

export const makeSettingsCipher = (instanceKey: Redacted.Redacted<string>) => {
  const decoded = Hex.decode(Redacted.value(instanceKey));
  const secret = Result.isSuccess(decoded) ? decoded.success : undefined;
  return {
    encrypt: (identity: string, value: string) =>
      Effect.gen(function* () {
        const key = yield* deriveKey(secret);
        const nonce = yield* (yield* SecureRandom.SecureRandom).randomBytes(NONCE_BYTES);
        const sealed = yield* (yield* Aead.Aead).encrypt(key, new TextEncoder().encode(value), {
          nonce,
          aad: new TextEncoder().encode(identity),
        });
        const body = sealed.subarray(0, sealed.length - TAG_BYTES);
        const stored = new Uint8Array(HEADER_BYTES + body.length);
        stored[0] = FORMAT;
        stored.set(nonce, 1);
        stored.set(sealed.subarray(sealed.length - TAG_BYTES), 1 + NONCE_BYTES);
        stored.set(body, HEADER_BYTES);
        return stored;
      }).pipe(Effect.provide(webCrypto)),
    decrypt: (identity: string, stored: Uint8Array) =>
      Effect.gen(function* () {
        if (stored.length < HEADER_BYTES || stored[0] !== FORMAT)
          return yield* new SettingsValueInvalid();
        const key = yield* deriveKey(secret);
        const body = stored.subarray(HEADER_BYTES);
        const sealed = new Uint8Array(body.length + TAG_BYTES);
        sealed.set(body, 0);
        sealed.set(stored.subarray(1 + NONCE_BYTES, HEADER_BYTES), body.length);
        const plain = yield* (yield* Aead.Aead).decrypt(key, sealed, {
          nonce: stored.subarray(1, 1 + NONCE_BYTES),
          aad: new TextEncoder().encode(identity),
        });
        return new TextDecoder("utf-8", { ignoreBOM: true }).decode(plain);
      }).pipe(Effect.provide(webCrypto)),
  };
};

export const sha256Hex = (value: string) =>
  Effect.flatMap(Digest.Digest, (digest) =>
    digest.digestHex(Digest.sha256, new TextEncoder().encode(value)),
  ).pipe(Effect.provide(Digest.layerWebCrypto));

export const randomBase64Url = (bytes: number) =>
  Effect.flatMap(SecureRandom.SecureRandom, (random) => random.randomBytes(bytes)).pipe(
    Effect.map(Base64Url.encode),
    Effect.provide(SecureRandom.layerWebCrypto),
  );
