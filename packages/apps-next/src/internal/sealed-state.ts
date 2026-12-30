import { Effect, Result, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { Base64Url } from "effect/encoding";
import { KeyValueStore } from "effect/persistence";

const hmac = (key: string, text: string) =>
  Effect.promise(async () => {
    const encoder = new TextEncoder();
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode(key),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return Base64Url.encode(
      new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, encoder.encode(text))),
    );
  });

const Sealed = Schema.fromJsonString(
  Schema.Struct({ scope: Schema.String, state: Schema.optional(Schema.String) }),
);

/**
 * A request state the app hands a caller and reads back on their continuation, signed with a
 * key kept in the app's own database under `keyName` and bound to `scope` (who asks, on which
 * build, for which call), so a state is good only for the continuation it was given for.
 */
export const sealedStates = (keyName: string) => {
  const key = Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const existing = yield* Effect.orDie(store.get(keyName));
    if (existing !== undefined) return existing;
    const made = Base64Url.encode(crypto.getRandomValues(new Uint8Array(32)));
    yield* Effect.orDie(store.set(keyName, made));
    return made;
  });
  const seal = (scope: string, state: string | undefined) =>
    Effect.gen(function* () {
      const body = Base64Url.encode(
        JSON.stringify(state === undefined ? { scope } : { scope, state }),
      );
      return `${body}.${yield* hmac(yield* key, body)}`;
    });
  const unseal = (scope: string, sealed: string) =>
    Effect.gen(function* () {
      const [body, signature] = sealed.split(".");
      if (body === undefined || signature !== (yield* hmac(yield* key, body)))
        return yield* new McpSchema.InvalidParams({ message: "requestState failed verification" });
      const decoded = Base64Url.decodeString(body);
      if (Result.isFailure(decoded))
        return yield* new McpSchema.InvalidParams({ message: "requestState is malformed" });
      const opened = yield* Schema.decodeUnknownEffect(Sealed)(decoded.success).pipe(
        Effect.mapError(
          () => new McpSchema.InvalidParams({ message: "requestState is malformed" }),
        ),
      );
      if (opened.scope !== scope)
        return yield* new McpSchema.InvalidParams({
          message: "requestState belongs to another request",
        });
      return opened.state;
    });
  return { seal, unseal };
};
