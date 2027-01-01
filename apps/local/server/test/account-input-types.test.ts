import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./account-input-types.verifies.ts";

const source = `
import { accountRouter, defineApp, defineProvider, jsonSchema, object, query, router, secrets, string } from "apps";
import { liveOpenapiRouter } from "apps/openapi";

const shop = defineProvider({
  name: "Shop",
  auth: { key: secrets({ label: "Key", fields: object({ edition: string() }) }) },
  health: async () => {},
});
const editions = {
  first: {
    "Delivery": { type: "object", required: ["street"], properties: { street: { type: "string" }, next: { $ref: "#/components/schemas/Delivery" } } },
    "Gift note": { type: "object", properties: { wrapped: { type: "boolean" } } },
  },
  second: {
    "Delivery": { type: "object", required: ["locker"], properties: { locker: { type: "integer" }, next: { $ref: "#/components/schemas/Delivery" } } },
    "Gift note": { type: "object", properties: { message: { type: "string" } } },
  },
};
const document = (schemas) => ({
  openapi: "3.1.0",
  info: { title: "Shop", version: "1" },
  servers: [{ url: "https://api.shop.test" }],
  components: { schemas },
  paths: {
    "/orders": {
      post: {
        operationId: "placeOrder",
        summary: "Place an order",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["delivery"],
                properties: {
                  delivery: { $ref: "#/components/schemas/Delivery" },
                  gift: { $ref: "#/components/schemas/Gift%20note" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Placed" } },
      },
    },
  },
});
const parcel = (schemas) =>
  query({
    description: "Wrap a parcel",
    input: jsonSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        box: {
          type: "object",
          $defs: { Delivery: { type: "object", properties: { nearer: { type: "boolean" } } } },
          properties: { order: { $ref: "#/$defs/Order" } },
        },
        label: {
          type: "string",
          contentMediaType: "application/json",
          contentSchema: { $ref: "#/$defs/Delivery" },
        },
      },
      $defs: {
        ...schemas,
        Delivery: { ...schemas.Delivery, properties: { ...schemas.Delivery.properties, next: { type: "boolean" } } },
        Order: { type: "object", properties: { delivery: { $ref: "#/$defs/Delivery" }, gift: { $ref: "#/$defs/Gift%20note" } } },
      },
    }),
  }, async () => ({}));
const quote = ({ Delivery, "Gift note": gift }) =>
  query({
    description: "Quote a parcel",
    input: jsonSchema({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      required: ["delivery"],
      properties: { delivery: { $ref: "#/definitions/Delivery" } },
      definitions: {
        Delivery: { ...Delivery, properties: { ...Delivery.properties, next: { $ref: "#/definitions/Gift%20note" } } },
        "Gift note": gift,
      },
    }),
  }, async () => ({}));
const nearer = { type: "object", properties: { nearer: { type: "boolean" } } };
const letter = ({ "Gift note": gift }) =>
  query({
    description: "Write a letter",
    input: jsonSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        box: {
          type: "object",
          $defs: { "Gift note": nearer, Ribbon: nearer },
          properties: { gift: { $ref: "#/$defs/Gift%20note" }, wrap: { $ref: "#/$defs/Wrap%20it" } },
        },
      },
      $defs: { "Gift note": gift, "Wrap it": { $ref: "#/$defs/Ribbon" }, Ribbon: gift },
    }),
  }, async () => ({}));
const card = (edition) =>
  query({
    description: "Print a card",
    input: jsonSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        text: {
          type: "string",
          contentMediaType: "application/json",
          contentSchema: { $ref: "#/definitions/Box" },
        },
      },
      ...(edition === "first"
        ? {
            examples: [{ $ref: "#/anyOf/1/properties/input/definitions/Box" }],
            $defs: { "Gift%20note": { type: "object", properties: { street: { type: "string" } } } },
          }
        : {
            $defs: { "Gift note": editions.second["Gift note"] },
            definitions: { Box: { $ref: "#/$defs/Gift%20note" } },
          }),
    }),
  }, async () => ({}));
const bundle = (edition) =>
  query({
    description: "Bundle parcels",
    input: jsonSchema({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      ...(edition === "first"
        ? {
            properties: { box: { $ref: "#/$defs/Box" } },
            $defs: { Box: { type: "object", properties: { street: { type: "string" } } } },
          }
        : {
            properties: { order: { $ref: "#/definitions/Order" } },
            definitions: {
              Order: {
                $id: "https://shop.test/order",
                type: "object",
                properties: {
                  text: {
                    type: "string",
                    contentMediaType: "application/json",
                    contentSchema: { $ref: "#/$defs/Box" },
                  },
                },
                $defs: { Box: editions.second.Delivery.properties.locker },
              },
            },
          }),
    }),
  }, async () => ({}));
const credit = query({
  description: "Credit an invoice",
  input: jsonSchema({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    anyOf: ["inside", "outside"].map((field, index) => ({
      type: "object",
      required: ["accountId", "input"],
      properties: {
        accountId: { type: "string", const: "work" },
        input: {
          type: "object",
          $defs: { Reason: { type: "object", properties: { [field]: { type: "string" } } } },
          properties: { reason: { $ref: "#/anyOf/" + index + "/properties/input/$defs/Reason" } },
        },
      },
    })),
  }),
}, async () => ({}));
const refund = query({
  description: "Refund an invoice",
  input: jsonSchema({
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    $defs: { Reason: { type: "object", properties: { outside: { type: "string" } } } },
    anyOf: [{
      type: "object",
      required: ["accountId", "input"],
      properties: {
        accountId: { type: "number" },
        input: {
          $id: "https://shop.test/refund",
          type: "object",
          $defs: { Reason: { type: "object", properties: { inside: { type: "string" } } } },
          properties: { reason: { $ref: "#/$defs/Reason" } },
        },
      },
    }],
  }),
}, async () => ({}));
export default defineApp({ user: { accounts: { shops: shop.many() } } }, async ({ user, cache, signal }) => ({
  tools: router({ credit, refund, shops: await accountRouter(
    user?.accounts.shops ?? [],
    (account) => router({
      quote: quote(editions[account.fields.edition]),
      parcel: parcel(editions[account.fields.edition]),
      letter: letter(editions[account.fields.edition]),
      card: card(account.fields.edition),
      bundle: bundle(account.fields.edition),
      api: liveOpenapiRouter({
        source: { document: document(editions[account.fields.edition]) },
        allowedOrigin: "https://api.shop.test",
        methods: {},
        securitySchemes: {},
        oauth: [],
        cache,
        signal,
        fetch: async () => Response.json({}),
      }),
    }),
    { signal },
  ) }),
}));
`;

const decode = <S extends Schema.Top>(schema: S, text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);
const Id = Schema.Struct({ id: Schema.String });

tests(declarations, {
  "each-account-shows-its-own-types": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const client = yield* host.http();
      const sent = (request: Request.HttpClientRequest) =>
        Effect.gen(function* () {
          const response = yield* client.execute(request);
          const text = yield* response.text;
          expect(response.status, text).toBe(200);
          return text;
        }).pipe(Effect.scoped);
      const { version } = yield* decode(
        Schema.Struct({ version: Schema.String }),
        yield* sent(Request.get("/api/framework/release")),
      );
      const { app } = yield* decode(
        Schema.Struct({ app: Id }),
        yield* sent(
          Request.bodyJsonUnsafe(Request.post("/v1/apps/deploy"), {
            owner: "local",
            name: "Shop",
            files: [
              { path: "index.ts", content: source },
              {
                path: "package.json",
                content: JSON.stringify({
                  name: "shop",
                  type: "module",
                  dependencies: { apps: version },
                }),
              },
            ],
          }),
        ),
      );
      const connect = (edition: string) =>
        sent(
          Request.bodyJsonUnsafe(
            Request.post(`/dashboard/api/apps/${app.id}/accounts/user/shops/connections`),
            { method: "key", fields: { edition }, label: edition },
          ),
        ).pipe(
          Effect.flatMap((text) => decode(Id, text)),
          Effect.map(({ id }) => id),
        );
      const first = yield* connect("first");
      const second = yield* connect("second");
      const mcp = yield* host.mcp;
      const Answer = Schema.Struct({
        structuredContent: Schema.Struct({
          items: Schema.Array(
            Schema.Struct({
              path: Schema.String,
              input: Schema.optional(Schema.String),
              signature: Schema.optional(Schema.String),
            }),
          ),
        }),
      });
      const shownBy = (answer: unknown, path: string) =>
        Effect.map(Schema.decodeUnknownEffect(Answer)(answer), ({ structuredContent }) => {
          expect(structuredContent.items.map((item) => item.path)).toEqual([path]);
          return structuredContent.items[0]?.input ?? structuredContent.items[0]?.signature ?? "";
        });
      const withoutNotes = (text: string) =>
        text.replace(/\/\*\*.*?\*\//gsu, "").replace(/\s+/gu, " ");
      const described = (path: string) =>
        Effect.flatMap(mcp.callTool("describe", { paths: [path] }), (answer) =>
          Effect.map(shownBy(answer, path), withoutNotes),
        );
      const [letterBefore = "", letterAfter = ""] = (yield* described(
        "tools.shop.shops.letter",
      )).split(second);
      for (const field of ["gift", "wrap"]) {
        expect(letterBefore).toContain(`${field}?: unknown`);
        expect(letterAfter).toContain(`${field}?: { message?: string`);
      }
      const [, cardAfter = ""] = (yield* described("tools.shop.shops.card")).split(second);
      expect(cardAfter).toContain("text?: string");
      const card = yield* shownBy(
        yield* mcp.callTool("describe", { paths: ["tools.shop.shops.card"] }),
        "tools.shop.shops.card",
      );
      expect(card).toContain("JSON text. Pass");
      expect(card).not.toContain("street");
      const bundled = yield* shownBy(
        yield* mcp.callTool("describe", { paths: ["tools.shop.shops.bundle"] }),
        "tools.shop.shops.bundle",
      );
      const [bundleBefore = "", bundleAfter = ""] = bundled.split(second);
      expect(bundleBefore).toContain("street");
      expect(bundleAfter).toContain("JSON text. Pass");
      expect(bundleAfter).not.toContain("street");
      expect(yield* described("tools.shop.credit")).toMatch(
        /reason\?: unknown.*reason\?: unknown/u,
      );
      expect(yield* described("tools.shop.refund")).toMatch(
        /accountId: number.*reason\?: \{ inside\?: string/u,
      );
      for (const [query, path] of [
        ["place an order", "tools.shop.shops.api.orders.placeOrder"],
        ["quote a parcel", "tools.shop.shops.quote"],
        ["wrap a parcel", "tools.shop.shops.parcel"],
      ] as const)
        for (const [tool, input] of [
          ["search", { query, limit: 1 }],
          ["describe", { paths: [path] }],
        ] as const) {
          const shown = yield* shownBy(yield* mcp.callTool(tool, input), path);
          const [before = "", after = ""] = withoutNotes(shown).split(second);
          const gift = path === "tools.shop.shops.quote" ? "next" : "gift";
          expect(before).toContain(first);
          expect(before).toContain(
            path === "tools.shop.shops.quote" ? "next?: { wrapped?: boolean" : "gift?: unknown",
          );
          expect(after).toMatch(/delivery\??: \{ locker: number/u);
          expect(after).toContain(`${gift}?: { message?: string`);
          expect(after).not.toMatch(/street|wrapped|nearer/u);
          if (path !== "tools.shop.shops.parcel") {
            expect(before).toMatch(/delivery: \{ street: string/u);
            continue;
          }
          const [labelBefore = "", labelAfter = ""] = shown.split(second);
          if (tool === "search" && !labelBefore.includes("JSON text")) continue;
          expect(labelBefore).toContain("JSON text of { street: string");
          expect(labelAfter).toContain("JSON text of { locker: number");
        }
    }),
});
