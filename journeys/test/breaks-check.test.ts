import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema } from "effect";
import type { Journey } from "../src/contracts/journey.ts";
import { checkBreaks } from "../src/implementation/breaks.ts";
import { journeys } from "../src/journeys/index.ts";
import declarations from "./breaks-check.verifies.ts";

const declared = (id: string): Journey => {
  const found = journeys.find((journey) => journey.id === id);
  if (found === undefined) throw new Error(`the suite has no journey ${id}`);
  return found;
};

const web = declared("browse-apps.web");
const cli = declared("browse-apps.cli");
const product = "apps/demo/src/value.ts";

const patchOf = (file: string, before: number, after: number) =>
  [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    "@@ -1 +1 @@",
    `-export const value = ${before};`,
    `+export const value = ${after};`,
    "",
  ].join("\n");

type Files = Readonly<Record<string, string | undefined>>;

type Row = {
  readonly rule: string;
  readonly change: (files: Files, value: number) => Files;
  readonly journey: string;
  readonly refusal: string;
};

const patchFile = (journey: Journey) => `journeys/breaks/${journey.id}.patch`;
const descriptionFile = (journey: Journey) => `journeys/breaks/${journey.id}.json`;

const rows: ReadonlyArray<Row> = [
  {
    rule: "a break file that belongs to no journey",
    change: (files, value) => ({
      ...files,
      "journeys/breaks/no-such.journey.patch": patchOf(product, value, value + 1),
    }),
    journey: "no-such.journey.patch",
    refusal: "journeys/breaks/no-such.journey.patch belongs to no journey",
  },
  {
    rule: "a journey with no patch",
    change: (files) => ({ ...files, [patchFile(web)]: undefined }),
    journey: web.id,
    refusal: `has no break: add ${patchFile(web)} (a change to product code under which it fails)`,
  },
  {
    rule: "a journey with no description",
    change: (files) => ({ ...files, [descriptionFile(cli)]: undefined }),
    journey: cli.id,
    refusal: `has no break: add ${descriptionFile(cli)} ({ "fails"`,
  },
  {
    rule: "a description that is not { fails, why }",
    change: (files) => ({ ...files, [descriptionFile(web)]: '{ "fails": "listed" }' }),
    journey: web.id,
    refusal: `${descriptionFile(web)} is not { "fails"`,
  },
  {
    rule: "a description naming where the journey cannot fail",
    change: (files) => ({
      ...files,
      [descriptionFile(web)]: JSON.stringify({ fails: "transcript", why: "It shows nothing." }),
    }),
    journey: web.id,
    refusal: `${descriptionFile(web)} names transcript; it must be one of ${web.checkpoints.map((checkpoint) => checkpoint.id).join(", ")}`,
  },
  {
    rule: "a patch that changes no file",
    change: (files) => ({ ...files, [patchFile(cli)]: "nothing to see\n" }),
    journey: cli.id,
    refusal: `${patchFile(cli)} changes no file`,
  },
  {
    rule: "a patch that changes a test",
    change: (files, value) => ({
      ...files,
      [patchFile(cli)]: patchOf("apps/demo/test/value.test.ts", value, value + 1),
    }),
    journey: cli.id,
    refusal:
      "changes apps/demo/test/value.test.ts; a break changes only product code under apps/ or packages/, never a test, a journey or the lab",
  },
  {
    rule: "a patch that changes code outside the product",
    change: (files, value) => ({
      ...files,
      [patchFile(web)]: patchOf("lab/src/value.ts", value, value + 1),
    }),
    journey: web.id,
    refusal: "changes lab/src/value.ts; a break changes only product code",
  },
  {
    rule: "a patch that no longer applies",
    change: (files, value) => ({ ...files, [patchFile(web)]: patchOf(product, value + 7, value) }),
    journey: web.id,
    refusal: `${patchFile(web)} no longer applies: `,
  },
];

tests(declarations, {
  "refuses-each-broken-rule": property(
    {
      value: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 })),
      fails: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 })),
    },
    ({ value, fails }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const at = web.checkpoints[fails % web.checkpoints.length]?.id ?? "listed";
        const valid: Files = {
          [product]: `export const value = ${value};\n`,
          [patchFile(web)]: patchOf(product, value, value + 1),
          [descriptionFile(web)]: JSON.stringify({ fails: at, why: "The list changes." }),
          [patchFile(cli)]: patchOf(product, value, value + 2),
          [descriptionFile(cli)]: JSON.stringify({ fails: "transcript", why: "It prints more." }),
        };
        const checked = (files: Files) =>
          Effect.gen(function* () {
            const root = yield* fs.makeTempDirectoryScoped();
            for (const [file, content] of Object.entries(files)) {
              if (content === undefined) continue;
              yield* fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true });
              yield* fs.writeFileString(path.join(root, file), content);
            }
            return yield* checkBreaks(root, [web, cli]);
          });
        expect(yield* checked(valid)).toEqual([]);
        for (const row of rows) {
          const problems = yield* checked(row.change(valid, value));
          expect(
            problems.some(
              (problem) => problem.journey === row.journey && problem.message.includes(row.refusal),
            ),
            `${row.rule}: ${JSON.stringify(problems)}`,
          ).toBe(true);
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    { runs: 6 },
  ),
});
