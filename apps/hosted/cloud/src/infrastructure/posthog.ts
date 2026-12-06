import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Output from "alchemy/Output";
import { Stage } from "alchemy/Stage";
import { Config, Effect, Redacted, Schema, Option } from "effect";
import type { PostHogOutput } from "./posthog-output.ts";
import { productionSiteTelemetry } from "../contracts/edge-paths.ts";
import { pinnedInProduction } from "./site-telemetry.ts";
import { workerRelease } from "./release.ts";

export const postHogSettings = Effect.gen(function* () {
  const dev = (yield* AlchemyContext).dev;
  const localPort = dev
    ? yield* Config.Number("POSTHOG_LOCAL_TEST_PORT").pipe(Config.option)
    : Option.none();
  if (Option.isSome(localPort)) {
    const port = yield* Schema.decodeUnknownEffect(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
    )(localPort.value).pipe(Effect.orDie);
    const host = `http://127.0.0.1:${port}`;
    return {
      env: (_release: Effect.Effect<string>) =>
        Effect.succeed({
          EXECUTOR_POSTHOG: Output.asOutput(
            Redacted.make(
              JSON.stringify({
                token: "synthetic-ingestion-key",
                host,
                path: "/api/0123456789abcdef",
                environment: "test-local",
                release: "fixture",
              }),
            ),
          ),
        }),
      build: {},
      analyticsProxy: Output.asOutput<string | null>("/api/0123456789abcdef"),
    };
  }
  const enabled =
    !dev && (yield* Config.Boolean("POSTHOG_ENABLED").pipe(Config.withDefault(false)));
  if (!enabled)
    return {
      env: (_release: Effect.Effect<string>) =>
        Effect.succeed({ EXECUTOR_POSTHOG: Output.asOutput(null) }),
      build: {},
      analyticsProxy: Output.asOutput<string | null>(null),
    };
  const environment = yield* Stage;
  const internalUserIds = (yield* Config.String("POSTHOG_INTERNAL_USER_IDS").pipe(
    Config.withDefault(""),
  ))
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  const output = yield* Output.stackRef<PostHogOutput>("executor-next-posthog");
  const proxyPath = output.pipe(
    Output.map((value) => value.proxyPath),
    Output.mapEffect(
      pinnedInProduction(
        environment,
        "The PostHog proxy path (executor-next-posthog proxyPath)",
        productionSiteTelemetry.analyticsProxy,
      ),
    ),
  );
  return {
    env: (release: Effect.Effect<string>) =>
      Effect.map(release, (release) => ({
        EXECUTOR_POSTHOG: Output.all(
          output.pipe(Output.map((value) => value.apiToken)),
          output.pipe(Output.map((value) => value.apiHost)),
          proxyPath,
        ).pipe(
          Output.map(([token, host, path]) =>
            Redacted.make(
              JSON.stringify({
                token: Redacted.value(token),
                host,
                path,
                environment,
                release,
                internalUserIds,
              }),
            ),
          ),
        ),
      })),
    build: {
      PUBLIC_POSTHOG_KEY: output.pipe(Output.map((value) => value.apiToken)),
      PUBLIC_POSTHOG_PATH: proxyPath,
      PUBLIC_POSTHOG_HOST: output.pipe(Output.map((value) => value.uiHost)),
      PUBLIC_EXECUTOR_ENVIRONMENT: environment,
      VITE_POSTHOG_KEY: output.pipe(Output.map((value) => value.apiToken)),
      VITE_POSTHOG_PATH: proxyPath,
      VITE_POSTHOG_HOST: output.pipe(Output.map((value) => value.uiHost)),
      VITE_EXECUTOR_ENVIRONMENT: environment,
    },
    analyticsProxy: proxyPath,
  };
});

export const postHogBindings = (worker: string) =>
  Effect.gen(function* () {
    const settings = yield* postHogSettings;
    return { env: yield* settings.env(workerRelease(worker)) };
  });
