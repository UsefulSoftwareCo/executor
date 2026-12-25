import { createHash } from "node:crypto";
import { Effect, Layer } from "effect";
import { Digest } from "effect/crypto";
import { Hex } from "effect/encoding";

const hashWithinTheTurn = (algorithm: Digest.Algorithm, data: Uint8Array) =>
  Effect.sync(() => new Uint8Array(createHash(algorithm.name).update(data).digest()));

export const digestWithinTheTurn = Layer.succeed(Digest.Digest, {
  digest: hashWithinTheTurn,
  digestHex: (algorithm, data) => Effect.map(hashWithinTheTurn(algorithm, data), Hex.encode),
});

export const turns = Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow, {
  discard: true,
});
