import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { baseOverlaysFor } from "../src/contracts/gate-paths.ts";
import declarations from "./gate-overlays.verifies.ts";

const landing = Schema.Literals(["main-1", "main-2", "main-3"]);

tests(declarations, {
  "overlay-until-landed": property(
    {
      landedIn: Schema.Array(landing),
      journeysPlanned: Schema.Boolean,
      held: Schema.Array(landing),
    },
    ({ landedIn, journeysPlanned, held }) =>
      Effect.sync(() => {
        const overlays = landedIn.map((landed, index) => ({
          commit: `overlay-${index}`,
          landedIn: landed,
        }));
        const baseHas = (commit: string) => held.some((landed) => landed === commit);
        const laid = baseOverlaysFor({ overlays, journeysPlanned, baseHas });
        if (!journeysPlanned) {
          expect(laid).toEqual([]);
          return;
        }
        for (const overlay of overlays)
          expect(laid.includes(overlay.commit)).toBe(!baseHas(overlay.landedIn));
        expect(laid).toEqual(
          overlays.map((overlay) => overlay.commit).filter((c) => laid.includes(c)),
        );
      }),
  ),
});
