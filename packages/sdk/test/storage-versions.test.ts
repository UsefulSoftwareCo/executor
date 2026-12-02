import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { column, idColumn, schema, table, type AnySchema } from "fumadb-effect/schema";
import {
  IndexOnlyVersionChangesTables,
  indexOnlyVersion,
  trailingIndexVersions,
} from "../src/implementation/storage-migrations.ts";
import declarations from "./storage-versions.verifies.ts";

const id = () => idColumn("id", Schema.String, { type: "varchar(255)" });
const owner = () => column("owner", Schema.String, { type: "varchar(255)" });
const shapes = [
  () => ({ notes: table("fixture_notes", { id: id(), owner: owner() }) }),
  () => ({
    notes: table("fixture_notes", { id: id(), owner: owner() }),
    tags: table("fixture_tags", { id: id() }),
  }),
  () => ({
    notes: table("fixture_notes", {
      id: id(),
      owner: owner(),
      title: column("title", Schema.NullOr(Schema.String), { type: "varchar(255)" }).default(null),
    }),
  }),
] as const;
const ownerIndex = ["CREATE INDEX IF NOT EXISTS fixture_notes_owner ON fixture_notes (owner)"];
const step = Schema.Struct({
  kind: Schema.Literals(["table change", "index-only", "index-only over other tables"]),
  shift: Schema.Literals([1, 2]),
});

tests(declarations, {
  "index-only-changes-no-tables": property(
    {
      first: Schema.Literals(["ordinary", "index-only"]),
      steps: Schema.Array(step).check(Schema.isBetweenLength(0, 5)),
    },
    ({ first, steps }) =>
      Effect.sync(() => {
        const ordinary = (shape: number, version: string): AnySchema =>
          schema({ version, tables: (shapes[shape % shapes.length] ?? shapes[0])() });
        const history: Array<AnySchema> = [];
        const indexOnly: Array<boolean> = [];
        let shape = 0;
        let refused: string | undefined;
        const start = ordinary(shape, "1.0.0");
        history.push(first === "ordinary" ? start : indexOnlyVersion(start, "1.0.0", ownerIndex));
        indexOnly.push(first === "index-only");
        if (first === "index-only") refused = "1.0.0";
        steps.forEach((next, index) => {
          const version = `1.0.${index + 1}`;
          const previous = history.at(-1) ?? start;
          if (next.kind === "table change") {
            shape += next.shift;
            history.push(ordinary(shape, version));
            indexOnly.push(false);
          } else if (next.kind === "index-only") {
            history.push(indexOnlyVersion(previous, version, ownerIndex));
            indexOnly.push(true);
          } else {
            history.push(
              indexOnlyVersion(ordinary(shape + next.shift, "0.0.0"), version, ownerIndex),
            );
            indexOnly.push(true);
            refused ??= version;
          }
        });
        const outcome = (() => {
          try {
            return { trailing: [...trailingIndexVersions(history)] };
          } catch (error) {
            if (error instanceof IndexOnlyVersionChangesTables) return { refused: error.version };
            throw error;
          }
        })();
        const lastOrdinary = indexOnly.lastIndexOf(false);
        expect(outcome).toEqual(
          refused === undefined
            ? { trailing: history.slice(lastOrdinary + 1).map((entry) => entry.version) }
            : { refused },
        );
      }),
    { runs: 200 },
  ),
});
