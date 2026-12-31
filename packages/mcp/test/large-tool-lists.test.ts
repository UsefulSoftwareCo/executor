import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { describeAfterLoading, runOverLargeLists } from "../testing/large-tool-lists.ts";
import declarations from "./large-tool-lists.verifies.ts";

tests(declarations, {
  "a-program-keeps-names-not-definitions": property(
    { apps: Schema.Literals([2, 4]), tools: Schema.Literals([10, 40]) },
    ({ apps, tools }) =>
      Effect.gen(function* () {
        const total = 32_000_000;
        const { held, execution, reads, calls } = yield* runOverLargeLists({
          apps,
          tools,
          chars: total / apps,
        });
        const each = Array.from({ length: apps }, (_, index) => index);

        expect(held).toBeLessThan(total / 4);
        expect(execution).toMatchObject({
          ok: true,
          value: {
            called: [...each.map(() => "called"), "waited"],
            described: {
              items: [
                {
                  path: "tools.app0.tool3",
                  description: "Reads app0 3.",
                  signature: expect.stringMatching(/field3: string/),
                },
              ],
              missing: [{ path: "app0.tool9999" }],
            },
            refused: expect.stringMatching(/AccountChoiceUnsupported/),
            chosen: "called",
          },
        });
        expect(calls).toEqual([
          ...each.map(() => ({ tool: "tool1", kind: "mutation" })),
          { tool: "tool2", kind: "query" },
          { tool: "tool1", kind: "mutation" },
        ]);
        expect(reads.slice(0, apps)).toEqual(each.map((index) => `app${index} active`));
        for (const read of reads.slice(apps)) expect(read).toBe("app0 version_0");
      }),
    { runs: 4 },
  ),
  "an-unreadable-definition-affects-its-own-tool": property(
    {
      again: Schema.Literals(["answers", "fails", "never answers", "lost the tool"]),
      paths: Schema.Literals([1, 8]),
    },
    ({ again, paths }) =>
      Effect.gen(function* () {
        const { outside, readsOutside, execution, seconds } = yield* describeAfterLoading({
          again,
          paths,
        });
        const described = (slug: string, index: number, readable: boolean) => ({
          path: `tools.${slug}.tool${index}`,
          description: readable
            ? `Reads ${slug} ${index}.`
            : expect.stringMatching(/could not be read just now/),
          signature: readable
            ? expect.stringMatching(new RegExp(`field${index}\\?: string`))
            : expect.not.stringMatching(/field/),
          readOnly: true,
        });
        const items = (readable: boolean) => [
          ...Array.from({ length: paths }, (_, index) => described("broken", index, readable)),
          described("fine", 0, true),
        ];

        expect(outside.items).toEqual(items(true));
        expect([...readsOutside].sort()).toEqual(["broken", "fine"]);
        expect(execution).toMatchObject({
          ok: true,
          value: { items: items(again === "answers"), missing: [] },
        });
        expect(seconds).toBeLessThan(15);
      }),
    { runs: 12 },
  ),
});
