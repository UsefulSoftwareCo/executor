import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Stage } from "alchemy/Stage";
import { ConfigProvider, Effect, Schema } from "effect";
import { cloudAuthRateLimit, productionStage } from "../src/infrastructure/stage.ts";
import declarations from "./auth-rate-limit.verifies.ts";

const stages = [
  productionStage,
  "development",
  "staging",
  "dev-checkout",
  "e2e-0123456789abcdef",
  "test-e2e-check",
  "test-preview",
  "test-pr-1",
] as const;
const loopbackOrigins = ["http://localhost:4411", "http://127.0.0.1:4411", "http://[::1]:4411"];

tests(declarations, {
  "never-off-in-production": property(
    {
      stage: Schema.Literals(stages),
      fromStageService: Schema.Boolean,
      origin: Schema.Literals([
        ...loopbackOrigins,
        "https://executor.sh",
        "https://cloud.example.com",
      ]),
      configured: Schema.Literals(["unset", "true", "false"]),
      localRuntime: Schema.Boolean,
    },
    ({ stage, fromStageService, origin, configured, localRuntime }) =>
      Effect.gen(function* () {
        const env: Record<string, string> = {
          BETTER_AUTH_URL: origin,
          ...(fromStageService ? {} : { ALCHEMY_STAGE: stage }),
          ...(configured === "unset" ? {} : { TEST_STAGE_AUTH_RATE_LIMIT: configured }),
        };
        const rule = cloudAuthRateLimit(localRuntime).pipe(
          Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env })),
        );
        const enabled = yield* fromStageService
          ? rule.pipe(Effect.provideService(Stage, stage))
          : rule;
        const e2eStage = stage.startsWith("test-e2e-");
        const mayBeOff =
          stage !== productionStage &&
          (e2eStage ||
            (localRuntime && (stage.startsWith("test-") || loopbackOrigins.includes(origin))));
        if (!mayBeOff) expect(enabled).toBe(true);
        if (e2eStage) expect(enabled).toBe(configured === "true");
        if (
          localRuntime &&
          !stage.startsWith("test-") &&
          stage !== productionStage &&
          loopbackOrigins.includes(origin)
        )
          expect(enabled).toBe(configured !== "false");
      }),
    { runs: 300 },
  ),
});
