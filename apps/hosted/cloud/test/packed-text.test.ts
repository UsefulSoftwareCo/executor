import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { packedTexts, packTexts } from "../src/implementation/packed-text.ts";
import declarations from "./packed-text.verifies.ts";

tests(declarations, {
  "comes-back-unchanged": property(
    { texts: Schema.Record(Schema.String, Schema.String) },
    ({ texts }) =>
      Effect.gen(function* () {
        const written = { ...texts, "skills/guide/SKILL.md": "Größe ≤ 5 → “ok” 🎯\n" };
        const read = packedTexts(packTexts(written));
        expect(yield* read).toEqual(written);
        expect(yield* read).toEqual(written);
      }),
  ),
});
