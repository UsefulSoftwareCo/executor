import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { publishSteps } from "../src/contracts/release-rules.ts";
import { lostHold } from "../src/implementation/publication-hold.ts";
import declarations from "./publication-hold.verifies.ts";

const guarded = ["image", "release", "npm", "homebrew", "image-channel", "feed"];

tests(declarations, {
  "a-lost-lock-stops-the-next-step": property(
    {
      version: Schema.Literals(["2.0.1", "2.0.0-beta.130"]),
      lostAfter: Schema.UndefinedOr(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: publishSteps.length })),
      ),
    },
    ({ version, lostAfter }) =>
      Effect.gen(function* () {
        const reached: Array<string> = [];
        let stopped: string | undefined;
        for (const [position, step] of publishSteps.entries()) {
          const held = Effect.sync(() => lostAfter === undefined || position < lostAfter);
          stopped = yield* lostHold({ version, step, held, reached });
          if (stopped !== undefined) break;
          reached.push(step);
        }
        const next =
          version === "2.0.1" && lostAfter !== undefined
            ? publishSteps.findIndex(
                (step, position) => position >= lostAfter && guarded.includes(step),
              )
            : -1;
        expect(reached).toEqual(next === -1 ? publishSteps : publishSteps.slice(0, next));
        if (next === -1) expect(stopped).toBeUndefined();
        else {
          expect(stopped).toContain(`stopped before ${publishSteps[next] ?? ""}`);
          for (const step of reached) expect(stopped).toContain(step);
        }
      }),
  ),
});
