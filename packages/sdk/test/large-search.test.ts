import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import type { StorageError } from "../src/contracts/shared.ts";
import { type LargeApp, largeSearch, searchReadBytes } from "../testing/large-search.ts";
import declarations from "./large-search.verifies.ts";

const small = {
  tools: 9,
  toolKilobytes: 1,
  routers: 3,
  routerKilobytes: 1,
  definitionKilobytes: 1,
};
const shapes: Readonly<Record<string, LargeApp>> = {
  small,
  tools: { ...small, toolKilobytes: 700 },
  routers: { ...small, routers: 9, routerKilobytes: 700 },
  "one-router": { ...small, routers: 1, routerKilobytes: 700 },
  "one-definition": { ...small, definitionKilobytes: 700 },
  "past-the-bound": { ...small, tools: 2, toolKilobytes: searchReadBytes / 1000 },
};

tests(declarations, {
  "large-results-come-in-pages": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        for (const [listing, shape] of Object.entries(shapes)) {
          yield* host.index(listing, shape);
          const pages: Array<number> = [];
          const readFrom = (offset: number): Effect.Effect<number, StorageError> =>
            Effect.gen(function* () {
              const { value, bytes } = yield* host.page(listing, offset, shape.tools);
              if (value.items.length > 1)
                expect(bytes, listing).toBeLessThan(searchReadBytes * 1.1);
              expect(value.items.length, listing).toBeGreaterThan(0);
              for (const [index, { tool, router }] of value.items.entries()) {
                const position = offset + index;
                expect(tool.name).toBe(host.name(position));
                expect(router?.path).toBe(`part${position % shape.routers}`);
                expect(tool.inputSchema).toMatchObject({ $defs: { Query: { type: "string" } } });
              }
              pages.push(value.items.length);
              const end = offset + value.items.length;
              expect(value.remaining, listing).toBe(shape.tools - end);
              return value.remaining === 0 ? end : yield* readFrom(end);
            });
          expect(yield* readFrom(0)).toBe(shape.tools);
          const whole = ["small", "one-router", "one-definition"].includes(listing);
          expect(pages.length === 1, `${listing}: ${pages.join(", ")}`).toBe(whole);
        }
      }),
    { runs: 1, setup: largeSearch },
  ),
  "checking-a-listing-leaves-out-its-routers": property(
    {},
    (_, { setup: host }) =>
      Effect.gen(function* () {
        const large = { ...small, routers: 8, routerKilobytes: 100 };
        yield* host.index("working", large);
        yield* host.index("failing", { ...large, failing: 2 });
        const working = yield* host.kept("working");
        expect(working.value).toMatchObject([{ at: 1, routers: [] }]);
        expect(working.bytes).toBeLessThan(1000);
        const failing = yield* host.kept("failing");
        expect(failing.value).toMatchObject([{ at: 1, routers: [{ path: "part2" }] }]);
      }),
    { runs: 1, setup: largeSearch },
  ),
});
