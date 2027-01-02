import { expect } from "@effect/vitest";
import { DeployedApp } from "@executor-js/sdk/core";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { newFormatDeploys } from "../testing/deployed-format.ts";
import declarations from "./deployed-format.verifies.ts";

tests(declarations, {
  "a-new-format-deploy-names-its-format": property(
    {},
    () =>
      Effect.gen(function* () {
        const { deployed, copied } = yield* newFormatDeploys;
        expect(copied.activeVersion).not.toBeNull();
        expect(copied).not.toHaveProperty("format");
        for (const app of deployed)
          expect(yield* Schema.encodeEffect(DeployedApp)(app)).toMatchObject({
            hostDeployment: app.activeVersion,
            format: {
              name: "v2",
              summary: "This app's format is v2 (apps 2).",
            },
          });
      }),
    { runs: 1 },
  ),
});
