import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { localServedApps } from "../testing/served-apps.ts";
import declarations from "./served-apps.verifies.ts";

tests(declarations, {
  "a-limited-grant-reads-only-its-apps": property(
    {},
    () =>
      Effect.gen(function* () {
        expect(yield* localServedApps(["app_one_new"])).toEqual({
          served: ["app_one_new"],
          asked: ["app_one_new"],
        });
        expect(yield* localServedApps(["app_one_today", "app_one_both"])).toEqual({
          served: [],
          asked: [],
        });
        expect(yield* localServedApps("every app")).toEqual({
          served: ["app_one_new", "app_two_new"],
          asked: ["app_one_new", "app_one_undeployed", "app_two_new", "app_two_undeployed"],
        });
      }),
    { runs: 1 },
  ),
});
