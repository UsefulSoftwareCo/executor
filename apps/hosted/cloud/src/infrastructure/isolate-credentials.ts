import { aesGcmCredentials, type Credentials } from "@executor-js/sdk/core";
import { Effect, Redacted } from "effect";

// external: a Worker isolate keeps one deployment's encryption key for its lifetime, so the
// AES-GCM key handles `aesGcmCredentials` derives are built once instead of on every request.
// They hold `CryptoKey`s, not request I/O, and are safe to share.
const credentialsBySecret = new Map<string, Credentials>();

export const isolateCredentials = (secret: Redacted.Redacted<string>) =>
  Effect.suspend(() => {
    const value = Redacted.value(secret);
    const cached = credentialsBySecret.get(value);
    if (cached !== undefined) return Effect.succeed(cached);
    return aesGcmCredentials(secret, globalThis.crypto).pipe(
      Effect.tap((credentials) =>
        Effect.sync(() => {
          credentialsBySecret.clear();
          credentialsBySecret.set(value, credentials);
        }),
      ),
    );
  });
