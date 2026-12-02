import { isLoopbackHostname } from "@executor-js/utils/url-policy";
import { Config, Effect, Option, Redacted, Schema } from "effect";
import { emulatedServices, type EmulatedServices } from "../contracts/emulators.ts";
import { cloudOrigin, testStage } from "./stage.ts";

export const cloudEmulators = Effect.gen(function* () {
  const value = yield* Config.Redacted("EXECUTOR_EMULATORS").pipe(Config.option);
  if (Option.isNone(value)) return Option.none<Redacted.Redacted<EmulatedServices>>();
  const stage = yield* testStage;
  const origin = new URL(yield* cloudOrigin);
  const loopbackOrigin = isLoopbackHostname(origin.hostname);
  if (!(Option.isSome(stage) && stage.value.name.startsWith("test-e2e-")) && !loopbackOrigin)
    return yield* Effect.die(
      new Error("Emulators require Cloud dev or a dedicated test-e2e- stage"),
    );
  const services = yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(emulatedServices(loopbackOrigin ? "hosted-or-loopback" : "hosted")),
  )(Redacted.value(value.value)).pipe(
    Effect.mapError(() => new Error("Invalid external emulator configuration")),
  );
  return Option.some(Redacted.make(services));
});

export const testStageEmulatorHost = Config.String("TEST_STAGE_EMULATOR_HOST").pipe(
  Config.withDefault("https://emulators.dev"),
);
