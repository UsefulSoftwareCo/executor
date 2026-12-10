import { Random } from "alchemy";
import { Config, Effect, Option, Redacted, Schema } from "effect";
import { testStage } from "./stage.ts";

const SigningSecret = Schema.Redacted(Schema.String.check(Schema.isMinLength(32)));
const EncryptionKey = Schema.Redacted(
  Schema.String.check(
    Schema.makeFilter((value) => /^[0-9a-f]{64}$/i.test(value), {
      message: "EXECUTOR_ENCRYPTION_KEY must be 32 hex-encoded bytes",
    }),
  ),
);

export interface CloudSecrets {
  readonly authSecret: Effect.Effect<Redacted.Redacted<string>>;
  readonly encryptionKey: Effect.Effect<Redacted.Redacted<string>>;
}

export const cloudEncryptionKey = Effect.gen(function* () {
  if (Option.isNone(yield* testStage)) {
    const encryptionKey = yield* Config.Redacted("EXECUTOR_ENCRYPTION_KEY").pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(EncryptionKey)),
    );
    return Effect.succeed(encryptionKey);
  }
  return yield* (yield* Random("EncryptionKey", { bytes: 32 })).text;
});

export const cloudSecrets = Effect.gen(function* () {
  const encryptionKey = yield* cloudEncryptionKey;
  if (Option.isNone(yield* testStage)) {
    const authSecret = yield* Config.Redacted("BETTER_AUTH_SECRET").pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(SigningSecret)),
    );
    return { authSecret: Effect.succeed(authSecret), encryptionKey } satisfies CloudSecrets;
  }
  const authSecret = yield* Random("AuthSecret");
  return { authSecret: yield* authSecret.text, encryptionKey } satisfies CloudSecrets;
});
