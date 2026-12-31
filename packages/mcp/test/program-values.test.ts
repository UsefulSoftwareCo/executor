import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { programHoldingRows } from "../testing/program-values.ts";
import declarations from "./program-values.verifies.ts";

const kept = [
  "rows",
  "rows.map((row) => ({ id: row.id, title: row.title, rating: row.rating, installs: row.installs, tags: row.tags, seller: row.seller, updated: row.updated }))",
];

tests(declarations, {
  "stay-near-their-text": property(
    {},
    () =>
      Effect.forEach(kept, (keeps) =>
        Effect.gen(function* () {
          const { held, answer } = yield* programHoldingRows(keeps, 20, 5_200);
          expect(answer).toContain('"rows":104000');
          expect(answer).toContain("Seller 5199");
          expect(held, keeps).toBeLessThan(2.6);
        }),
      ),
    { runs: 1 },
  ),
});
