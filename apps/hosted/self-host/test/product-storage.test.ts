import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { productStorage } from "../testing/product-storage.ts";
import declarations from "./product-storage.verifies.ts";

const Step = Schema.Struct({
  end: Schema.Literals(["commit", "rollback", "none"]),
  rows: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 40 })),
  table: Schema.Boolean,
});

tests(declarations, {
  "transactions-reach-storage-whole": property(
    { steps: Schema.Array(Step).check(Schema.isMinLength(1), Schema.isMaxLength(6)) },
    ({ steps }) =>
      Effect.gen(function* () {
        const storage = yield* productStorage;
        const kept = "select id, length(body) as size from kept order by id";
        const expected: Array<{ id: number; size: number }> = [];
        yield* storage.run("create table kept (id integer primary key, body text not null)");
        let next = 0;
        for (const [index, step] of [
          ...steps,
          { end: "commit", rows: 3, table: true } as const,
        ].entries()) {
          const ids = Array.from({ length: step.rows }, () => ++next);
          const insert = (id: number) =>
            storage.run(`insert into kept values (${id}, repeat('x', ${id * 97}))`);
          if (step.end !== "none") yield* storage.run("begin");
          const before = yield* storage.written;
          if (step.table) yield* storage.run(`create table extra_${index} (id integer)`);
          yield* Effect.forEach(ids, insert, { discard: true });
          if (step.end !== "none") {
            expect(yield* storage.written, "an open transaction writes nothing").toBe(before);
            if (index === steps.length)
              expect(yield* storage.afterCrash(kept), "a crash before commit").toEqual(expected);
            yield* storage.run(step.end);
          }
          if (step.end !== "rollback") expected.push(...ids.map((id) => ({ id, size: id * 97 })));
        }
        expect(yield* storage.afterCrash(kept), "a crash after commit").toEqual(expected);
      }),
    { runs: 4 },
  ),
});
