import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema } from "effect";
import type { Journey } from "../src/contracts/journey.ts";
import { checkRecordedOrder } from "../src/implementation/listings.ts";
import { journeys } from "../src/journeys/index.ts";
import declarations from "./recorded-order-check.verifies.ts";

const declared = (id: string): Journey => {
  const found = journeys.find((journey) => journey.id === id);
  if (found === undefined) throw new Error(`the suite has no journey ${id}`);
  return found;
};

const appLink = (indent: string, name: string) =>
  `${indent}- link "Open ${name}":\n${indent}  - /url: /apps/${name.toLowerCase()}`;

tests(declarations, {
  "refuses-an-undeclared-random-order": property(
    {
      names: Schema.Array(Schema.Literals(["Notebook", "Kitchen", "Weather", "Calendar"])).check(
        Schema.isBetweenLength(2, 4),
      ),
      depth: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 })),
    },
    ({ names, depth }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const indent = "  ".repeat(depth);
        const suite = declared("browse-apps.web");
        const journey: Journey = {
          ...suite,
          checkpoints: suite.checkpoints.map((checkpoint) => ({
            id: checkpoint.id,
            behavior: checkpoint.behavior,
            caption: checkpoint.caption,
          })),
        };
        const [first, second] = journey.checkpoints;
        if (first === undefined || second === undefined)
          throw new Error("browse-apps.web has fewer than two checkpoints");
        const recorded = (tree: string, checkpoint = first) =>
          Effect.gen(function* () {
            const root = yield* fs.makeTempDirectoryScoped();
            const directory = path.join(root, "journeys/test/__journeys__", journey.id);
            yield* fs.makeDirectory(directory, { recursive: true });
            yield* fs.writeFileString(path.join(directory, `${checkpoint.id}.aria.yml`), tree);
            return root;
          });
        const listed = [
          "- main:",
          `${indent.slice(2)}- list:`,
          ...names.map((name) => appLink(indent, name)),
        ].join("\n");

        const refused = yield* checkRecordedOrder(yield* recorded(listed), [journey]);
        expect(refused).toHaveLength(1);
        expect(refused[0]?.journey).toBe(journey.id);
        expect(refused[0]?.message).toContain(
          `checkpoint ${first.id} shows two or more link "Open …" items`,
        );
        expect(refused[0]?.message).toContain(`declare unordered: { items: 'link "Open '`);

        const unordered: Journey = {
          ...journey,
          checkpoints: journey.checkpoints.map((checkpoint) =>
            checkpoint.id === first.id
              ? { ...checkpoint, unordered: { items: 'link "Open ', because: "ids are random" } }
              : checkpoint,
          ),
        };
        expect(yield* checkRecordedOrder(yield* recorded(listed), [unordered])).toEqual([]);

        const other = yield* checkRecordedOrder(yield* recorded(listed, second), [unordered]);
        expect(other.map((problem) => problem.message)).toEqual([
          expect.stringContaining(`checkpoint ${second.id} shows two or more`),
        ]);

        const one = ["- main:", appLink(indent, names[0] ?? "Notebook")].join("\n");
        expect(yield* checkRecordedOrder(yield* recorded(one), [journey])).toEqual([]);

        const apart = [
          "- main:",
          appLink(indent, names[0] ?? "Notebook"),
          appLink(`${indent}  `, names[1] ?? "Kitchen"),
        ].join("\n");
        expect(yield* checkRecordedOrder(yield* recorded(apart), [journey])).toEqual([]);

        const separated = names
          .map((name) =>
            [`${indent.slice(2)}- region "${name}":`, appLink(indent, name)].join("\n"),
          )
          .join("\n");
        expect(
          yield* checkRecordedOrder(yield* recorded(`- main:\n${separated}`), [journey]),
        ).toEqual([]);

        expect(yield* checkRecordedOrder(yield* fs.makeTempDirectoryScoped(), [journey])).toEqual(
          [],
        );
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 20 },
  ),
});
