import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import appsManifest from "../../apps-next/package.json" with { type: "json" };
import { admitsEffect, builtWithNewerApps, servesAppsPin } from "../src/worker/framework-pins.ts";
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
  "older-exact-pins-are-served": property(
    {
      minor: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 })),
      patch: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 })),
      prerelease: Schema.Int.check(Schema.isBetween({ minimum: 4, maximum: 30 })),
    },
    ({ minor, patch, prerelease }) =>
      Effect.sync(() => {
        const older = [
          `2.0.0-next.${prerelease}`,
          "2.0.0",
          `2.${minor}.${patch}`,
          `2.${minor + 1}.0-next.1`,
        ];
        const host = { version: `2.${minor + 1}.${patch}` };
        for (const pin of older) {
          for (const spelled of [`=${pin}`, `= ${pin}`, `v${pin}`, ` ${pin} `])
            expect(servesAppsPin(host, spelled)).toBe(true);
          expect(servesAppsPin(host, pin)).toBe(true);
          expect(builtWithNewerApps(host, pin)).toContain(pin);
          expect(builtWithNewerApps(host, pin)).toContain(host.version);
        }
        expect(servesAppsPin(host, host.version)).toBe(true);
        expect(builtWithNewerApps(host, host.version)).toBeUndefined();
        expect(builtWithNewerApps(host, "^2.0.0")).toBeUndefined();
        const refused = [
          `2.${minor + 1}.${patch + 1}`,
          `2.${minor + 2}.0`,
          "2.0.0-next.3",
          "3.0.0",
          "0.0.1-beta.167",
          `~2.${minor + 2}.0`,
        ];
        for (const pin of refused) {
          expect(servesAppsPin(host, pin)).toBe(false);
          expect(builtWithNewerApps(host, pin)).toBeUndefined();
        }
        const preview = `2.0.0-next.${prerelease}`;
        const nextPreview = { version: `2.0.0-next.${prerelease + 1}` };
        expect(servesAppsPin(nextPreview, preview)).toBe(true);
        expect(builtWithNewerApps(nextPreview, preview)).toContain(nextPreview.version);
        expect(servesAppsPin({ version: preview }, nextPreview.version)).toBe(false);
        expect(servesAppsPin({ version: preview }, "2.0.0")).toBe(false);
        expect(servesAppsPin({ version: "3.0.0" }, `2.${minor}.${patch}`)).toBe(false);
      }),
  ),
});
