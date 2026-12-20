import { Settings } from "apps";
import { Config, Duration, Effect, Redacted } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

export const settings = Settings.declare({
  TIME_ZONE: Settings.text("Time zone", { default: "UTC" }),
  BATCH_SIZE: Settings.text("Messages per batch", { default: "50" }),
  POLL_EVERY: Settings.text("How often to look for new mail", { default: "5 minutes" }),
  SIGNING_SECRET: Settings.secret("Webhook signing secret"),
});

// #region setting
// A setting: Effect's own Config, as an environment variable would be read on a computer. A
// setting is text, and Config parses it: a number, a length of time, a choice. Its declared
// default is what Config reads until a person sets it.
export const zone = Config.String("TIME_ZONE");
export const batchSize = Config.Int("BATCH_SIZE");
export const pollEvery = Config.Duration("POLL_EVERY");
// #endregion setting

export const SettingsRoute = HttpRouter.add(
  "GET",
  "/settings",
  Effect.gen(function* () {
    return HttpServerResponse.jsonUnsafe({
      zone: yield* zone,
      batchSize: yield* batchSize,
      pollEveryMs: Duration.toMillis(yield* pollEvery),
    });
  }).pipe(Effect.orDie),
);

// #region secret
// A secret comes back Redacted: it prints as <redacted> in logs and errors. Take the value
// only where it is used.
export const sign = (body: string) =>
  Effect.gen(function* () {
    const secret = yield* settings.SIGNING_SECRET;
    const key = yield* Effect.promise(() =>
      crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(Redacted.value(secret)),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      ),
    );
    return new Uint8Array(
      yield* Effect.promise(() => crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))),
    );
  });
// #endregion secret
