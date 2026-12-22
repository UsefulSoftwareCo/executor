import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AppId, OwnerId, ToolName, VersionId } from "../src/contracts/shared.ts";
import { ToolSearchListing, type Tool, type ToolSearchTarget } from "../src/contracts/tools.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { makeToolSearch } from "../src/implementation/tool-search.ts";
import declarations from "./tool-listing-page.verifies.ts";

const app = AppId.make("app_listing");
const version = VersionId.make("dpl_listing");
const accounts = { app: {} };
const kept = ToolSearchListing.make("listing_kept");
const gone = ToolSearchListing.make("listing_gone");

const Shape = Schema.Struct({
  group: Schema.Literals(["issues", "Issues", "repo"]),
  readOnly: Schema.Boolean,
  properties: Schema.Array(Schema.Literals(["zeta", "alpha", "10", "2", "__proto__x", "ünï"])),
  schema: Schema.Literals(["object", "no properties", "properties not an object"]),
  output: Schema.Boolean,
});

const toolOf = (shape: typeof Shape.Type, index: number): Tool => {
  const names = [...new Set(shape.properties)];
  return {
    app,
    version,
    name: ToolName.make(`${shape.group}.op_${index}`),
    description: `Operation ${index}`,
    readOnly: shape.readOnly,
    router: shape.group,
    inputSchema: {
      type: "object",
      ...(shape.schema === "no properties"
        ? {}
        : {
            properties:
              shape.schema === "object"
                ? Object.fromEntries(names.map((name) => [name, { type: "string", title: name }]))
                : "text",
          }),
      ...(names[0] === undefined ? {} : { required: [names[0]] }),
      $defs: { Shared: { type: "string", enum: ["a", "b"] } },
    },
    ...(shape.output
      ? { outputSchema: { type: "object", $defs: { Shared: { type: "null" } } } }
      : {}),
  };
};

const scopes = {
  all: () => [],
  "read-only": () => [{ readOnly: true, names: [] }],
  named: (items: ReadonlyArray<Tool>) => [
    { readOnly: false, names: items.slice(0, 2).map((tool) => tool.name) },
  ],
  none: () => [{ readOnly: false, names: [] }],
};
const routers = [undefined, "issues", "issues.op_1", "absent"];
const pages = [
  { offset: 0, limit: 25 },
  { offset: 0, limit: 2 },
  { offset: 2, limit: 3 },
  { offset: 50, limit: 3 },
];

tests(declarations, {
  "one-target-lists-as-ranked": property(
    { shapes: Schema.Array(Shape).check(Schema.isBetweenLength(1, 12)) },
    ({ shapes }) =>
      Effect.gen(function* () {
        const storage = yield* makeExecutorStorage({ provider: "postgresql" });
        yield* storage.migrate;
        const search = makeToolSearch({ store: storage.toolSearch, crypto: yield* hostCrypto });
        const items = shapes.map(toolOf);
        yield* search.index(
          { listing: kept, owner: OwnerId.make("owner"), app, version, at: 1, accounts },
          {
            catalog: { version, accounts },
            items,
            routers: [{ path: "issues", title: "Issues" }],
          },
        );
        for (const listing of [kept, gone])
          for (const scope of Object.values(scopes))
            for (const below of routers)
              for (const range of pages) {
                const target = (named: ToolSearchListing): ToolSearchTarget => ({
                  listing: named,
                  app,
                  accounts,
                  labels: ["Listing"],
                  scopes: scope(items),
                  ...(below === undefined ? {} : { below }),
                });
                const one = target(listing);
                const listsNothing = target(gone);
                const ranked = yield* search.page({
                  ...range,
                  query: "",
                  targets: [one, listsNothing],
                });
                const page = yield* search.page({ ...range, query: "", targets: [one] });
                expect({ ...page, missing: [...page.missing, 1] }).toEqual(ranked);
                expect(page.missing).toEqual(listing === kept ? [] : [0]);
              }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
        ),
      ),
    {
      runs: 3,
      regressions: {
        "every kind of schema": {
          shapes: [
            {
              group: "repo",
              readOnly: true,
              properties: ["zeta", "alpha", "2"],
              schema: "object",
              output: true,
            },
            { group: "issues", readOnly: false, properties: [], schema: "object", output: false },
            {
              group: "Issues",
              readOnly: true,
              properties: ["alpha"],
              schema: "no properties",
              output: true,
            },
            {
              group: "issues",
              readOnly: true,
              properties: ["zeta"],
              schema: "properties not an object",
              output: false,
            },
          ],
        },
      },
    },
  ),
});
