import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { GraphQl } from "apps/graphql";
import * as Testing from "apps/testing";
import { type Duration, Effect, Fiber, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";
import { buildSchema, graphql, type GraphQLSchema } from "graphql";

const server = McpServer.layerHttpRequestScoped({
  name: "graphql-shared",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
});

const books = buildSchema(`
  input BookFilter { author: String, and: BookFilter }
  type Book { id: ID! title: String! author: String! }
  type Query { "Books on the shelf." books(filter: BookFilter): [Book!]! }
`);

/** An endpoint for `schema` that counts its introspections and may take `delay` to answer one. */
const endpoint = (schema: GraphQLSchema, delay?: Duration.Input) => {
  const counted = { introspections: 0 };
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const body =
        request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "{}";
      const { query, variables } = JSON.parse(body) as {
        query: string;
        variables?: Record<string, unknown>;
      };
      if (query.includes("__schema")) {
        counted.introspections += 1;
        if (delay !== undefined) yield* Effect.sleep(delay);
      }
      const result = yield* Effect.promise(() =>
        graphql({
          schema,
          source: query,
          variableValues: variables ?? {},
          rootValue: { books: () => [{ id: "1", title: "Dune", author: "Herbert" }] },
          fieldResolver: (source, _args, _context, info) =>
            typeof source?.[info.fieldName] === "function"
              ? source[info.fieldName]()
              : (source?.[info.fieldName] ?? (info.fieldName.startsWith("op") ? "done" : null)),
        }),
      );
      return HttpClientResponse.fromWeb(request, Response.json(result));
    }),
  );
  return { counted, http };
};

const open = GraphQl.tools({
  prefix: "gql",
  description: "A shelf of books.",
  url: "https://books.example.test/graphql",
}).pipe(Layer.provide(server));

const perMember = GraphQl.tools({
  prefix: "gql",
  description: "A shelf of books, read as each member.",
  url: "https://books.example.test/graphql",
  http: HttpClient.HttpClient,
}).pipe(Layer.provide(server));

interface AnsweredTool {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: unknown;
  readonly annotations?: Readonly<Record<string, unknown>>;
  readonly _meta?: Readonly<Record<string, unknown>>;
}

interface Answered {
  readonly result?: {
    readonly tools?: ReadonlyArray<AnsweredTool>;
    readonly tool?: AnsweredTool | null;
    readonly instructions?: string;
  };
  readonly error?: { readonly message: string };
}

const rpc = (
  test: Testing.TestApp,
  method: string,
  params: Record<string, unknown>,
  options: { readonly executor?: boolean; readonly as?: string } = {},
) =>
  Effect.gen(function* () {
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": method,
          ...(typeof params["name"] === "string" ? { "mcp-name": params["name"] } : {}),
          ...(options.executor
            ? { "x-executor-call": JSON.stringify({ kind: "internal", via: "listing" }) }
            : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      { as: options.as ?? "u1" },
    );
    return (yield* Effect.promise(() => response.json())) as Answered;
  });

it.effect("ten concurrent first listings introspect the endpoint once", () =>
  Effect.gen(function* () {
    const { counted, http } = endpoint(books, "1 second");
    const test = yield* Testing.make(open, { http, print: "none" });
    const listings = yield* Effect.forkChild(
      Effect.forEach(
        Array.from({ length: 10 }, (_, index) => `u${index}`),
        (as) => test.listTools({ as }),
        { concurrency: "unbounded" },
      ),
    );
    yield* test.advance("2 seconds");
    const listed = yield* Fiber.join(listings);
    expect(listed.map((tools) => tools.map((tool) => tool.name))).toEqual(
      Array.from({ length: 10 }, () => ["gql.query_books"]),
    );
    expect(counted.introspections).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("a listing that stops waiting does not fail the introspection others wait for", () =>
  Effect.gen(function* () {
    const { counted, http } = endpoint(books, "5 seconds");
    const test = yield* Testing.make(open, { http, print: "none" });
    const leaving = yield* Effect.forkChild(test.listTools({ as: "u1" }));
    const staying = yield* Effect.forkChild(test.listTools({ as: "u2" }));
    yield* test.advance("1 second");
    yield* Fiber.interrupt(leaving);
    yield* test.advance("5 seconds");
    expect((yield* Fiber.join(staying)).map((tool) => tool.name)).toEqual(["gql.query_books"]);
    expect(counted.introspections).toBe(1);
  }).pipe(Effect.scoped),
);

it.effect("members introspect apart and never share a listing in flight", () =>
  Effect.gen(function* () {
    const { counted, http } = endpoint(books, "1 second");
    const test = yield* Testing.make(perMember, { http, print: "none" });
    const listings = yield* Effect.forkChild(
      Effect.forEach(["u1", "u2"], (as) => test.listTools({ as }), { concurrency: "unbounded" }),
    );
    yield* test.advance("2 seconds");
    yield* Fiber.join(listings);
    expect(counted.introspections).toBe(2);
  }).pipe(Effect.scoped),
);

it.effect(
  "Executor's own listing carries summaries without schemas, and executor/describe the whole tool",
  () =>
    Effect.gen(function* () {
      const { http } = endpoint(books);
      const test = yield* Testing.make(open, { http, print: "none" });
      const listed = yield* rpc(test, "tools/list", {}, { executor: true });
      expect(listed.result?.tools).toEqual([
        {
          name: "gql.query_books",
          description: "Books on the shelf.",
          annotations: expect.objectContaining({ readOnlyHint: true, destructiveHint: false }),
          inputSchema: { type: "object" },
          _meta: { "io.executor/describe": "per-tool" },
        },
      ]);
      const whole = (yield* test.listTools({ as: "u1" }))[0]?.inputSchema;
      const described = yield* rpc(test, "executor/describe", { name: "gql.query_books" });
      expect(described.result?.tool?.inputSchema).toEqual(whole);
      expect(JSON.stringify(whole)).toContain("BookFilter");
      const missing = yield* rpc(test, "executor/describe", { name: "gql.query_nothing" });
      expect(missing.result?.tool).toBeNull();
    }).pipe(Effect.scoped),
);

it.effect("five members whose endpoint answers the same schema keep one copy of it", () =>
  Effect.gen(function* () {
    const { http } = endpoint(books);
    const test = yield* Testing.make(perMember, { http, print: "none" });
    for (const as of ["u1", "u2", "u3", "u4", "u5"]) yield* test.listTools({ as });
    const rows = yield* test.sql<{
      readonly id: string;
    }>`SELECT id FROM apps_key_value WHERE id LIKE 'apps/graphql/%' ORDER BY id`.pipe(Effect.orDie);
    const ids = rows.map((row) => row.id);
    expect(ids.filter((id) => id.endsWith("/pointer"))).toHaveLength(5);
    const pieces = ids.filter((id) => /\/(page|tool)\/\d+$/u.test(id));
    expect(pieces.length).toBeGreaterThan(0);
    expect(pieces.every((id) => id.includes("/content/"))).toBe(true);
    expect(new Set(pieces.map((id) => id.split("/").at(-3))).size).toBe(1);
    for (const as of ["u1", "u5"])
      expect((yield* test.callTool("gql.query_books", { select: "title" }, { as })).text).toBe(
        JSON.stringify({ books: [{ title: "Dune" }] }),
      );
  }).pipe(Effect.scoped),
);

it.effect(
  "a member who moves to another schema leaves the shared copy, and a copy nobody holds is removed",
  () =>
    Effect.gen(function* () {
      let schema = books;
      const http = HttpClient.make((request) =>
        Effect.gen(function* () {
          const body =
            request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "{}";
          const { query } = JSON.parse(body) as { query: string };
          const result = yield* Effect.promise(() => graphql({ schema, source: query }));
          return HttpClientResponse.fromWeb(request, Response.json(result));
        }),
      );
      const test = yield* Testing.make(perMember, { http, print: "none" });
      const revisions = Effect.map(
        test.sql<{
          readonly id: string;
        }>`SELECT id FROM apps_key_value WHERE id LIKE 'apps/graphql/%/content/%/holders'`.pipe(
          Effect.orDie,
        ),
        (rows) => rows.length,
      );
      yield* test.listTools({ as: "u1" });
      yield* test.listTools({ as: "u2" });
      expect(yield* revisions).toBe(1);
      schema = buildSchema(`type Query { "Shelves." shelves: [String!]! }`);
      yield* test.advance(`${GraphQl.FRESH_FOR_MS + 1} millis`);
      yield* test.listTools({ as: "u1" });
      expect(yield* revisions).toBe(2);
      yield* test.listTools({ as: "u2" });
      expect(yield* revisions).toBe(1);
      expect((yield* test.listTools({ as: "u2" })).map((tool) => tool.name)).toEqual([
        "gql.query_shelves",
      ]);
    }).pipe(Effect.scoped),
);

/**
 * A schema whose input types, each reaching the next, make every field's input schema large:
 * `fields` root fields each take the head of a chain of `chain` input types of 30 described fields.
 */
const deepSchema = (fields: number, chain: number, extra = "") => {
  const described = "A described field of a large input type, long enough to weigh. ".repeat(3);
  const inputs = Array.from(
    { length: chain },
    (_, index) =>
      `input I${index} { ${Array.from({ length: 30 }, (_, field) => `"${described}" f${field}: String`).join(" ")} ${index + 1 < chain ? `next: I${index + 1}` : ""} }`,
  ).join("\n");
  const roots = Array.from(
    { length: fields },
    (_, index) => `"Operation ${index}." op${index}(input: I0, note: String): String`,
  ).join(" ");
  return buildSchema(
    `${inputs}\n${extra}\ntype Query { ${roots} "Plain." plain(id: ID!): String }`,
  );
};

it.effect(
  "input schemas too large to list whole are abridged, largest first, and every field stays listed and callable",
  () =>
    Effect.gen(function* () {
      const schema = deepSchema(30, 50);
      const { http } = endpoint(schema);
      const test = yield* Testing.make(open, { http, print: "none" });
      const listed = yield* test.listTools({ as: "u1" });
      expect(listed).toHaveLength(31);
      const sizes = listed.map((tool) => JSON.stringify(tool.inputSchema).length);
      expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(8 * 1024 * 1024);
      const abridged = listed.filter((tool) =>
        JSON.stringify(tool.inputSchema).includes("not described here"),
      );
      const whole = listed.filter((tool) => JSON.stringify(tool.inputSchema).includes("$defs"));
      expect(abridged.length).toBeGreaterThan(0);
      expect(whole.length).toBeGreaterThan(0);
      expect(abridged.length + whole.length).toBe(30);
      const plain = listed.find((tool) => tool.name === "gql.query_plain");
      expect(JSON.stringify(plain?.inputSchema)).not.toContain("not described here");
      const shortened = abridged[0]?.inputSchema as {
        readonly properties: {
          readonly arguments: { readonly properties: Record<string, unknown> };
        };
      };
      expect(shortened.properties.arguments.properties["input"]).toEqual({
        anyOf: [
          {
            type: "object",
            description:
              "A GraphQL I0, not described here: the full input schema of this field is too large to list",
          },
          { type: "null" },
        ],
      });
      expect(shortened.properties.arguments.properties["note"]).toEqual({
        anyOf: [{ type: "string" }, { type: "null" }],
      });
      const warnings = (yield* test.logs).filter((line) => line.level === "Warn");
      expect(warnings.map((line) => line.message).join("\n")).toContain(
        `${abridged.length} of its 31 tools name their input object arguments by GraphQL type instead`,
      );
      const called = yield* test.callTool(
        abridged[0]?.name ?? "",
        { arguments: { input: { f0: "x", next: { f1: "y" } } } },
        { as: "u1" },
      );
      expect(called.isError).toBe(false);
    }).pipe(Effect.scoped),
);

it.effect("one field's input schema past its own bound is abridged alone", () =>
  Effect.gen(function* () {
    const huge = Array.from(
      { length: 90 },
      (_, index) =>
        `input H${index} { ${Array.from({ length: 30 }, (_, field) => `"${"A described field. ".repeat(12)}" h${field}: String`).join(" ")} ${index + 1 < 90 ? `next: H${index + 1}` : ""} }`,
    ).join("\n");
    const schema = buildSchema(
      `${huge}\ninput Small { name: String }\ntype Query { "Huge." huge(input: H0): String "Small." small(input: Small): String }`,
    );
    const { http } = endpoint(schema);
    const test = yield* Testing.make(open, { http, print: "none" });
    const listed = yield* test.listTools({ as: "u1" });
    const byName = new Map(listed.map((tool) => [tool.name, JSON.stringify(tool.inputSchema)]));
    expect(byName.get("gql.query_huge")).toContain("not described here");
    expect(byName.get("gql.query_small")).toContain('"$defs":{"Small"');
  }).pipe(Effect.scoped),
);
