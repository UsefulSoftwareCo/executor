import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Output from "alchemy/Output";
import { Stage } from "alchemy/Stage";
import { Config, Effect, Option, Schema } from "effect";
import type { SentryOutput } from "./sentry-output.ts";
import { productionSiteTelemetry } from "../contracts/edge-paths.ts";
import { pinnedInProduction } from "./site-telemetry.ts";
import { workerRelease } from "./release.ts";

export const sentrySettings = Effect.gen(function* () {
  const dev = (yield* AlchemyContext).dev;
  const localPort = dev
    ? yield* Config.Number("SENTRY_LOCAL_TEST_PORT").pipe(Config.option)
    : Option.none();
  if (Option.isSome(localPort)) {
    const port = yield* Schema.decodeUnknownEffect(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
    )(localPort.value).pipe(Effect.orDie);
    return {
      env: (release: Effect.Effect<string>) =>
        Effect.map(release, (release) => ({
          EXECUTOR_SENTRY: Output.asOutput({
            localTest: true,
            dsn: `http://synthetic@127.0.0.1:${port}/1`,
            browserDsn: `http://synthetic@127.0.0.1:${port}/1`,
            tunnel: "/api/fedcba9876543210/submit",
            environment: "test-local",
            release,
          }),
        })),
      build: {
        PUBLIC_SENTRY_DSN: `http://synthetic@127.0.0.1:${port}/1`,
        PUBLIC_SENTRY_TUNNEL: "/api/fedcba9876543210/submit",
        PUBLIC_EXECUTOR_ENVIRONMENT: "test-local",
      },
      errorTunnel: Output.asOutput<string | null>("/api/fedcba9876543210/submit"),
    };
  }
  const enabled = !dev && (yield* Config.Boolean("SENTRY_ENABLED").pipe(Config.withDefault(false)));
  if (!enabled)
    return {
      env: (_release: Effect.Effect<string>) =>
        Effect.succeed({ EXECUTOR_SENTRY: Output.asOutput(null) }),
      build: {},
      errorTunnel: Output.asOutput<string | null>(null),
    };
  const environment = yield* Stage;
  const output = yield* Output.stackRef<SentryOutput>("executor-next-sentry");
  yield* Config.Redacted("SENTRY_AUTH_TOKEN");
  const url = yield* Config.NonEmptyString("SENTRY_URL");
  const tunnel = output.pipe(
    Output.map((value) => value.browserTunnel),
    Output.mapEffect(
      pinnedInProduction(
        environment,
        "The Sentry browser tunnel (executor-next-sentry browserTunnel)",
        productionSiteTelemetry.errorTunnel,
      ),
    ),
  );
  return {
    env: (release: Effect.Effect<string>) =>
      Effect.map(release, (release) => ({
        EXECUTOR_SENTRY: Output.all(output, tunnel).pipe(
          Output.map(([value, path]) => ({
            dsn: value.cloudDsn,
            browserDsn: value.browserDsn,
            tunnel: path,
            environment,
            release,
          })),
        ),
      })),
    build: {
      PUBLIC_SENTRY_TUNNEL: tunnel,
      PUBLIC_SENTRY_DSN: output.pipe(Output.map((value) => value.browserDsn)),
      PUBLIC_EXECUTOR_ENVIRONMENT: environment,
      VITE_SENTRY_TUNNEL: tunnel,
      VITE_SENTRY_DSN: output.pipe(Output.map((value) => value.browserDsn)),
      VITE_EXECUTOR_ENVIRONMENT: environment,
      SENTRY_ORG: output.pipe(Output.map((value) => value.organization)),
      SENTRY_PROJECT: output.pipe(Output.map((value) => value.browserProject)),
      SENTRY_URL: url,
    },
    errorTunnel: tunnel,
  };
});

export const sentryBindings = (worker: string) =>
  Effect.gen(function* () {
    const settings = yield* sentrySettings;
    return { env: yield* settings.env(workerRelease(worker)) };
  });
