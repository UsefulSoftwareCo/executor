import { Effect, Redacted } from "effect";
import { Base64 } from "effect/encoding";

export const xSignature = (secret: Redacted.Redacted<string>, message: string) =>
  Effect.promise(() =>
    crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(Redacted.value(secret)),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    ),
  ).pipe(
    Effect.flatMap((key) =>
      Effect.promise(() => crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message))),
    ),
    Effect.map((digest) => `sha256=${Base64.encode(new Uint8Array(digest))}`),
  );

export const sameSignature = (expected: string, given: string) => {
  const a = new TextEncoder().encode(expected);
  const b = new TextEncoder().encode(given);
  let difference = a.length ^ b.length;
  for (let index = 0; index < a.length; index++) difference |= a[index]! ^ (b[index] ?? 0);
  return difference === 0;
};
