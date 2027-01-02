import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Cursor } from "@executor-js/sdk/contracts";
import { Effect, Schema } from "effect";
import { type ToolsAnswer, withSkillsHost } from "../testing/deployment-skills.ts";
import { pagesRead } from "../testing/tool-pages.ts";
import declarations from "./tool-pages.verifies.ts";

const pool = [
  "open",
  "close",
  "Close",
  "billing.refund",
  "a%b",
  "with space",
  "zählen",
  "~1~open",
  "tab\tbed",
] as const;
const before = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const toolsNamed = (names: ReadonlyArray<string>) =>
  names.map((name, index) => ({
    name,
    description: `${index}: ${name}`,
    inputSchema: { type: "object" },
  }));
const askForSomeone: ToolsAnswer = {
  error: {
    code: -32001,
    message: "Ask for someone",
    data: { reason: "caller-required", prefix: null },
  },
};

tests(declarations, {
  "pages-hold-the-limit-and-add-up": property(
    {
      names: Schema.Array(Schema.Literals(pool)).check(Schema.isMinLength(1), Schema.isUnique()),
    },
    ({ names }) =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          for (const perMember of [false, true]) {
            const { app, deploy } = yield* host.install(perMember ? "Mine" : "Shop");
            const read = (version: string, tools: ReturnType<typeof toolsNamed>) =>
              Effect.gen(function* () {
                yield* deploy({
                  id: `${version}_${app}`,
                  packaged: [],
                  served: [],
                  listsTools: (caller) =>
                    perMember && caller === undefined ? askForSomeone : { tools },
                });
                const descriptions = tools.map(({ description }) => description);
                const whole = yield* host.request().listTools({ app });
                expect(whole.items.map(({ description }) => description)).toEqual(descriptions);
                expect(whole.next).toBeUndefined();

                const cursors = new Set<string>();
                for (const limit of [1, 2, 3]) {
                  const pages = yield* pagesRead(host.request(), {
                    app,
                    limit,
                    atMost: tools.length + 1,
                  });
                  const listed = pages.flatMap(({ items }) =>
                    items.map(({ description }) => description),
                  );
                  expect(pages.map(({ items }) => items.length)).toEqual(
                    Array.from({ length: Math.ceil(tools.length / limit) }, (_, index) =>
                      Math.min(limit, tools.length - index * limit),
                    ),
                  );
                  expect(listed.toSorted(before)).toEqual(descriptions.toSorted(before));
                  for (const { next } of pages) if (next !== undefined) cursors.add(next);
                }
                for (const cursor of cursors) expect(cursor).toMatch(/^[ -~]+$/u);

                for (const { name } of tools) {
                  const rest = yield* host
                    .request()
                    .listTools({ app, limit: 2_000, cursor: Cursor.make(name) });
                  const first = tools.findIndex((tool) => tool.name === name);
                  expect(rest.items.map(({ description }) => description).toSorted(before)).toEqual(
                    tools
                      .filter(
                        (tool, index) => tool.name > name || (tool.name === name && index > first),
                      )
                      .map(({ description }) => description)
                      .toSorted(before),
                  );
                }
                return [...cursors];
              });
            const named = [...names, names[0]!, names[0]!];
            const cursors = yield* read("dpl_first", toolsNamed(named));
            yield* read("dpl_second", toolsNamed([...named, ...cursors]));
          }
        }),
      ),
    { runs: 2 },
  ),
  "next-page-follows-a-redeploy": property(
    {
      first: Schema.Array(Schema.Literals(pool)).check(Schema.isMinLength(2), Schema.isUnique()),
      second: Schema.Array(Schema.Literals(pool)).check(Schema.isMinLength(1), Schema.isUnique()),
    },
    ({ first, second }) =>
      withSkillsHost((host) =>
        Effect.gen(function* () {
          for (const removed of [false, true]) {
            const { app, deploy } = yield* host.install(removed ? "Without" : "With");
            const deployed = (id: string, names: ReadonlyArray<string>) =>
              deploy({
                id: `${id}_${app}`,
                packaged: [],
                served: [],
                listsTools: () => ({ tools: toolsNamed(names) }),
              });
            yield* deployed("dpl_first", first);
            const page = yield* host.request().listTools({ app, limit: 1 });
            const last = page.items[0]!.name;
            expect(page.next).toBeDefined();

            const others = second.filter((name) => name !== last);
            const names = ["0", ...others, removed ? "other" : last];
            yield* deployed("dpl_second", names);
            const rest = yield* host.request().listTools({
              app,
              version: page.version,
              limit: 2_000,
              cursor: page.next,
            });
            expect(rest.version).toBe(`dpl_second_${app}`);
            expect(rest.items.map(({ name }) => name)).toEqual(
              names.filter((name) => name > last).toSorted(before),
            );
            expect(rest.next).toBeUndefined();
          }
        }),
      ),
    { runs: 2 },
  ),
});
