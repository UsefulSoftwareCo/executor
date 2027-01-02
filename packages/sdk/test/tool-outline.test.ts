import { expect } from "@effect/vitest";
import { emptyDatabase, property, tests } from "@executor-js/lab";
import { Effect, Layer, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { AppId, OwnerId, ToolName, VersionId } from "../src/contracts/shared.ts";
import { ToolSearchListing, type Tool, type ToolSearchTarget } from "../src/contracts/tools.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { makeToolSearch } from "../src/implementation/tool-search.ts";
import declarations from "./tool-outline.verifies.ts";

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
  accounts: Schema.Literals([0, 1, 2]),
  ownAccountId: Schema.Boolean,
});

const accountSchemas = (accounts: number, input: Tool["inputSchema"], ownAccountId: boolean) => ({
  type: "object",
  $defs: input["$defs"] ?? {},
  anyOf: Array.from({ length: accounts }, (_, account) => ({
    type: "object",
    properties: {
      accountId: ownAccountId ? { type: "string" } : { type: "string", const: `acc_${account}` },
      input: account === 0 ? input : { type: "object", properties: { later: { type: "null" } } },
    },
    required: ["accountId", "input"],
  })),
});

const toolOf = (shape: typeof Shape.Type, index: number): Tool => {
  const names = [...new Set(shape.properties)];
  const input: Tool["inputSchema"] = {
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
  };
  return {
    app,
    version,
    name: ToolName.make(`${shape.group}.op_${index}`),
    description: `Operation ${index}`,
    readOnly: shape.readOnly,
    router: shape.group,
    inputSchema:
      shape.accounts === 0 ? input : accountSchemas(shape.accounts, input, shape.ownAccountId),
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

const appTexts = {
  none: undefined,
  short: "Track the work.",
  "blank lines first": "\n \t Track the work.\nAnd more.",
  long: "ünï 😀 ".repeat(20),
  "an escaped NUL": "Track\u0000 the work.",
  "half a surrogate pair": "Track\ud800 the work.",
  "a backslash before an escaped NUL": "Track\\\u0000 the work.",
  "backslashes that only look like escapes": "C:\\udata, \\u0000 and \\\\ud800.",
};
const AppText = Schema.Literals([
  "none",
  "short",
  "blank lines first",
  "long",
  "an escaped NUL",
  "half a surrogate pair",
  "a backslash before an escaped NUL",
  "backslashes that only look like escapes",
]);
const unreadable: ReadonlyArray<typeof AppText.Type> = [
  "an escaped NUL",
  "half a surrogate pair",
  "a backslash before an escaped NUL",
];
const appDescriptionOf = (text: typeof AppText.Type, limit: number) =>
  unreadable.includes(text) || appTexts[text] === undefined
    ? undefined
    : [...appTexts[text].replace(/^[ \t\r\n]+/u, "")].slice(0, limit).join("");

const limits = [
  { tools: 25, described: 8, appDescription: 50 },
  { tools: 3, described: 2 },
  { tools: 1, described: 1 },
];
const other = ToolSearchListing.make("listing_other");
const otherApp = AppId.make("app_other");
const texted = ToolSearchListing.make("listing_texted");
const textedApp = AppId.make("app_texted");

const outlinedInput = ({ properties, required }: Tool["inputSchema"]) => ({
  type: "object",
  ...(required === undefined ? {} : { required }),
  ...(typeof properties === "object" && properties !== null
    ? { properties: Object.fromEntries(Object.keys(properties).map((name) => [name, true])) }
    : {}),
});
const Branches = Schema.Array(
  Schema.Struct({
    properties: Schema.Struct({
      accountId: Schema.Struct({ const: Schema.optionalKey(Schema.String) }),
      input: Schema.Record(Schema.String, Schema.Json),
    }),
  }),
);

const outlined = (tool: Tool, described: boolean): Tool => {
  const { anyOf } = tool.inputSchema;
  const first = anyOf === undefined ? undefined : Schema.decodeUnknownSync(Branches)(anyOf)[0];
  const own = first?.properties.accountId.const === undefined ? undefined : first;
  return {
    app: tool.app,
    version: tool.version,
    name: tool.name,
    description: "",
    ...(tool.readOnly === true ? { readOnly: true } : {}),
    inputSchema: !described
      ? { type: "object" }
      : own === undefined
        ? outlinedInput(tool.inputSchema)
        : {
            type: "object",
            anyOf: [
              {
                type: "object",
                properties: {
                  accountId: { type: "string" },
                  input: outlinedInput(own.properties.input),
                },
                required: ["accountId", "input"],
              },
            ],
          },
  };
};

tests(declarations, {
  "outline-matches-each-listing": property(
    { shapes: Schema.Array(Shape).check(Schema.isBetweenLength(1, 12)), text: AppText },
    ({ shapes, text }) =>
      Effect.gen(function* () {
        const storage = yield* makeExecutorStorage({ provider: "postgresql" });
        yield* storage.migrate;
        const search = makeToolSearch({ store: storage.toolSearch, crypto: yield* hostCrypto });
        const items = shapes.map(toolOf);
        const write = (listing: ToolSearchListing, id: AppId, tools: ReadonlyArray<Tool>) =>
          search.index(
            { listing, owner: OwnerId.make("owner"), app: id, version, at: 1, accounts },
            { catalog: { version, accounts }, items: tools, routers: [] },
          );
        yield* write(kept, app, items);
        yield* write(
          other,
          otherApp,
          items.toReversed().map((tool) => ({ ...tool, app: otherApp })),
        );
        yield* search.index(
          {
            listing: texted,
            owner: OwnerId.make("owner"),
            app: textedApp,
            version,
            at: 1,
            accounts,
          },
          {
            catalog: { version, accounts },
            items: [
              {
                app: textedApp,
                version,
                name: ToolName.make("issues.track"),
                description: "Track",
                readOnly: true,
                inputSchema: { type: "object" },
              },
            ],
            routers: [
              { path: "issues", description: "A group's text, \u0000 unreadable." },
              {
                path: "",
                ...(appTexts[text] === undefined ? {} : { description: appTexts[text] }),
              },
            ],
          },
        );
        for (const scope of Object.values(scopes))
          for (const below of routers) {
            const target = (listing: ToolSearchListing, id: AppId): ToolSearchTarget => ({
              listing,
              app: id,
              accounts,
              labels: [],
              scopes: scope(items),
              ...(below === undefined ? {} : { below }),
            });
            const targets = [
              target(kept, app),
              target(gone, app),
              { ...target(other, otherApp), scopes: [] },
              target(kept, otherApp),
              target(texted, textedApp),
            ];
            const each = yield* Effect.forEach(targets, (one) =>
              search.page({ targets: [one], query: "", offset: 0, limit: 25 }),
            );
            for (const outline of limits) {
              const page = yield* search.page({
                targets,
                query: "ignored",
                offset: 9,
                limit: 1,
                outline,
              });
              expect(page.missing).toEqual([1, 3]);
              expect(page.unlisted).toEqual(
                each.map((listed) => Math.max(0, listed.items.length - outline.tools)),
              );
              expect(page.appDescriptions).toEqual(
                outline.appDescription === undefined
                  ? undefined
                  : each.map(({ items }, target) =>
                      target === 4 && items.length > 0
                        ? appDescriptionOf(text, outline.appDescription)
                        : undefined,
                    ),
              );
              const expected = each.flatMap((listed, target) =>
                listed.items.slice(0, outline.tools).map((item, index) => ({
                  target,
                  also: [],
                  tool: outlined(item.tool, index < outline.described),
                })),
              );
              expect(page.items).toEqual(expected);
              const order = (listed: ReadonlyArray<{ readonly tool: Tool }>) =>
                listed.map(({ tool }) => Object.keys(Object(tool.inputSchema["properties"])));
              expect(order(page.items)).toEqual(order(expected));
            }
          }
      }).pipe(
        Effect.provide(
          Layer.mergeAll(emptyDatabase(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
        ),
      ),
    {
      runs: 3,
      regressions: {
        ...Object.fromEntries(
          AppText.literals.map((text) => [
            `an app whose text is: ${text}`,
            {
              shapes: [
                {
                  group: "issues" as const,
                  readOnly: false,
                  properties: [],
                  schema: "object" as const,
                  output: false,
                  accounts: 0 as const,
                  ownAccountId: false,
                },
              ],
              text,
            },
          ]),
        ),
        "every kind of schema": {
          text: "short",
          shapes: [
            {
              group: "repo",
              readOnly: true,
              properties: ["zeta", "alpha", "2"],
              schema: "object",
              output: true,
              accounts: 2,
              ownAccountId: false,
            },
            {
              group: "issues",
              readOnly: false,
              properties: [],
              schema: "object",
              output: false,
              accounts: 1,
              ownAccountId: false,
            },
            {
              group: "Issues",
              readOnly: true,
              properties: ["alpha"],
              schema: "no properties",
              output: true,
              accounts: 1,
              ownAccountId: false,
            },
            {
              group: "issues",
              readOnly: true,
              properties: ["zeta"],
              schema: "properties not an object",
              output: false,
              accounts: 0,
              ownAccountId: false,
            },
            {
              group: "repo",
              readOnly: true,
              properties: ["alpha"],
              schema: "object",
              output: false,
              accounts: 1,
              ownAccountId: true,
            },
          ],
        },
      },
    },
  ),
});
