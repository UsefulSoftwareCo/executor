import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Stack, type StackSpec } from "alchemy";
import * as Axiom from "alchemy/Axiom";
import { Stage } from "alchemy/Stage";
import { ConfigProvider, Effect } from "effect";
import { telemetryResources } from "../src/infrastructure/telemetry.ts";
import declarations from "./telemetry-retention.verifies.ts";

const limits = (stage: string) =>
  Effect.gen(function* () {
    const stack: StackSpec = {
      name: "test",
      stage,
      resources: {},
      bindings: {},
      actions: {},
      output: undefined,
    };
    yield* telemetryResources.pipe(
      Effect.provideService(Stack, stack),
      Effect.provideService(Axiom.Providers, {
        kind: "ProviderCollection",
        providers: {},
        get: () => undefined,
      }),
    );
    return Object.fromEntries(
      Object.values(stack.resources)
        .filter(({ Type }) => Type === "Axiom.Dataset")
        .map(({ Props }) => [
          Props.name,
          Props.useRetentionPeriod === true ? Props.retentionDays : undefined,
        ]),
    );
  }).pipe(
    Effect.provideService(Stage, stage),
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({})),
  );

tests(declarations, {
  "details-expire": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const [stage, owner, days] of [
          ["v2", "v2", 180],
          ["staging", "staging", undefined],
          ["test", "test", undefined],
          ["test-telemetry", "test", undefined],
        ] as const)
          expect(yield* limits(stage)).toStrictEqual({
            [`executor-next-${owner}-traces`]: days,
            [`executor-next-${owner}-logs`]: days,
            [`executor-next-${owner}-metrics`]: undefined,
            [`executor-next-${owner}-security`]: 400,
          });
      }),
    { runs: 1 },
  ),
});
