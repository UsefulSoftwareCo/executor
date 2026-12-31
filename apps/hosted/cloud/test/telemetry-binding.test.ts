import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Stack } from "alchemy";
import { AlchemyContext } from "alchemy/AlchemyContext";
import * as Axiom from "alchemy/Axiom";
import * as Output from "alchemy/Output";
import { Stage } from "alchemy/Stage";
import { State } from "alchemy/State";
import { ConfigProvider, Effect, Redacted, Schema } from "effect";
import { telemetryBindings } from "../src/infrastructure/telemetry.ts";
import declarations from "./telemetry-binding.verifies.ts";

const collector = "https://collector.example";

const deployed = (stage: string) =>
  Effect.gen(function* () {
    const stack = { name: "test", stage, resources: {}, bindings: {}, actions: {} };
    const bindings = yield* telemetryBindings("Api").pipe(
      Effect.provideService(Stack, stack),
      Effect.provideService(Axiom.Providers, {
        kind: "ProviderCollection",
        providers: {},
        get: () => undefined,
      }),
    );
    const attributes = {
      otelTracesEndpoint: `${collector}/v1/traces`,
      otelLogsEndpoint: `${collector}/v1/logs`,
      otelMetricsEndpoint: `${collector}/v1/metrics`,
      token: Redacted.make("ingest-token"),
    };
    const resources = Object.fromEntries(
      Object.keys(stack.resources).map((name) => [
        name,
        name === "SecurityIngest"
          ? { ...attributes, token: Redacted.make("security-token") }
          : attributes,
      ]),
    );
    const bound = yield* Output.evaluate(bindings.EXECUTOR_TELEMETRY, resources);
    return JSON.parse(Redacted.value(bound)) as unknown;
  }).pipe(
    Effect.provideService(Stage, stage),
    Effect.provideService(AlchemyContext, { dotAlchemy: ".alchemy", dev: false, adopt: false }),
    Effect.provideService(State, Effect.die("unexpected state read")),
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({
        EXECUTOR_BUILD_VERSION: "release",
        TEST_STAGE_TELEMETRY: "export",
      }),
    ),
  );

tests(declarations, {
  "no-metrics-target": property(
    { stage: Schema.Literals(["v2", "test-telemetry"]) },
    ({ stage }) =>
      Effect.gen(function* () {
        const owner = stage === "v2" ? "v2" : "test";
        const target = (signal: string) => ({
          url: `${collector}/v1/${signal}`,
          headers: {
            Authorization: "Bearer ingest-token",
            "X-Axiom-Dataset": `executor-next-${owner}-${signal}`,
          },
        });
        expect(yield* deployed(stage)).toEqual({
          service: "executor-cloud",
          clock: "cloudflare-io",
          version: "release",
          environment: stage,
          traces: target("traces"),
          logs: target("logs"),
          audit: {
            url: `${collector}/v1/logs`,
            headers: {
              Authorization: "Bearer security-token",
              "X-Axiom-Dataset": `executor-next-${owner}-security`,
            },
          },
        });
      }),
    { runs: 4 },
  ),
});
