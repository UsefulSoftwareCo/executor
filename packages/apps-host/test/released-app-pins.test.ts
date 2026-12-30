import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import appsManifest from "../../apps-next/package.json" with { type: "json" };
import { admitsEffect, servesAppsPin } from "../src/worker/framework-pins.ts";
import declarations from "./released-app-pins.verifies.ts";

tests(declarations, {
  "deployed-pins-still-build": property(
    {
      apps: Schema.Literals(["2.0.0-next.4", "^2.0.0-next.4", "~2.0.0-next.4"]),
      effect: Schema.Literal("4.1.6"),
    },
    ({ apps, effect }) =>
      Effect.sync(() => {
        expect(servesAppsPin(appsManifest, apps)).toBe(true);
        expect(admitsEffect(appsManifest, effect)).toBe(true);
      }),
  ),
});
