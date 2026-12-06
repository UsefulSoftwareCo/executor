import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { app } from "./index.ts";

const documentUrl = "https://docs.shop.example.test/openapi.json";

const shopDocument = (extra: Record<string, unknown> = {}) => ({
  openapi: "3.1.0",
  info: { title: "Shop", version: "1.0.0" },
  servers: [{ url: "https://api.shop.example.test/v1" }],
  paths: {
    "/customers": {
      get: {
        operationId: "GetCustomers",
        summary: "List customers",
        responses: {
          "200": {
            description: "Customers",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Customers" } } },
          },
        },
      },
    },
    ...extra,
  },
  components: {
    schemas: {
      Customers: { type: "object", properties: { data: { type: "array" } } },
    },
  },
});

const refunds = {
  "/refunds": {
    post: {
      operationId: "PostRefunds",
      summary: "Refund a charge",
      requestBody: {
        content: { "application/json": { schema: { type: "object" } } },
      },
      responses: { "200": { description: "The refund" } },
    },
  },
};

const standIn = () => {
  const seen = {
    documents: 0,
    calls: [] as Array<string>,
    document: shopDocument(),
    down: false,
  };
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      if (request.url === documentUrl) {
        seen.documents++;
        return HttpClientResponse.fromWeb(
          request,
          seen.down ? new Response("down", { status: 503 }) : Response.json(seen.document),
        );
      }
      seen.calls.push(`${request.method} ${url.pathname}`);
      return HttpClientResponse.fromWeb(request, Response.json({ data: [{ id: "cus_1" }] }));
    }),
  );
  return { seen, http };
};

const listed = (test: Testing.TestApp) =>
  Effect.gen(function* () {
    const response = yield* test.fetch(
      new Request("http://app.test/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2026-07-28",
          "mcp-method": "tools/list",
          "x-executor-call": JSON.stringify({
            kind: "internal",
            via: "listing",
            readsUnavailableParts: true,
          }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/list",
          params: {
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities": {},
            },
          },
        }),
      }),
      { as: "ada" },
    );
    const answer = (yield* Effect.promise(() => response.json())) as {
      readonly result?: {
        readonly tools: ReadonlyArray<{ readonly name: string; readonly description?: string }>;
      };
      readonly error?: unknown;
    };
    if (answer.result === undefined) return [`error: ${JSON.stringify(answer.error)}`];
    const unavailable = answer.result.tools.find((tool) => tool.name.endsWith(".unavailable"));
    if (unavailable !== undefined) return [`error: ${unavailable.description ?? ""}`];
    return answer.result.tools.map((tool) => tool.name).sort();
  });

const storedKeys = (test: Testing.TestApp) =>
  Effect.map(test.sql<{ readonly id: string }>`SELECT id FROM apps_key_value ORDER BY id`, (rows) =>
    rows.map((row) => row.id),
  ).pipe(Effect.orDie);

it.effect("a document at an address is fetched once and stored; a call reads only its piece", () =>
  Effect.gen(function* () {
    const { seen, http } = standIn();
    const test = yield* Testing.make(app, { http, tokens: { "shop:ada": "t-ada" }, print: "none" });
    expect(yield* listed(test)).toEqual(["shop.GetCustomers"]);
    expect(seen.documents).toBe(1);
    expect(yield* listed(test)).toEqual(["shop.GetCustomers"]);
    expect(seen.documents).toBe(1);
    const keys = yield* storedKeys(test);
    expect(keys).toContain("apps/openapi/shop/pointer");
    expect(keys.filter((key) => key.includes("/operations/"))).toHaveLength(1);
    expect(keys.filter((key) => key.includes("/definitions/"))).toHaveLength(1);
    const called = yield* test.callTool("shop.GetCustomers", {}, { as: "ada" });
    expect(called.isError).toBe(false);
    expect(called.structured).toEqual({ data: [{ id: "cus_1" }] });
    expect(seen.calls).toEqual(["GET /v1/customers"]);
    expect(seen.documents).toBe(1);
  }),
);

it.effect("a fresh copy of the app calls from the store without fetching the document", () =>
  Effect.gen(function* () {
    const database = join(mkdtempSync(join(tmpdir(), "openapi-shop-")), "app.sqlite");
    const { seen, http } = standIn();
    const first = yield* Testing.make(app, {
      http,
      database,
      tokens: { "shop:ada": "t-ada" },
      print: "none",
    });
    yield* listed(first);
    expect(seen.documents).toBe(1);
    const second = yield* Testing.make(app, {
      http,
      database,
      tokens: { "shop:ada": "t-ada" },
      print: "none",
    });
    const called = yield* second.callTool("shop.GetCustomers", {}, { as: "ada" });
    expect(called.isError).toBe(false);
    expect(seen.documents).toBe(1);
  }),
);

it.effect(
  "past five minutes a listing answers the stored copy and reloads it in the background; a failed reload serves the copy for a day, backing off between attempts, and a call never reloads",
  () =>
    Effect.gen(function* () {
      const { seen, http } = standIn();
      const test = yield* Testing.make(app, {
        http,
        tokens: { "shop:ada": "t-ada" },
        print: "none",
      });
      yield* listed(test);
      yield* test.advance("4 minutes");
      yield* listed(test);
      expect(seen.documents).toBe(1);
      seen.document = shopDocument(refunds);
      yield* test.advance("2 minutes");
      const called = yield* test.callTool("shop.GetCustomers", {}, { as: "ada" });
      expect(called.isError).toBe(false);
      expect(seen.documents, "a call past the fresh window does not reload").toBe(1);
      expect(
        yield* listed(test),
        "a listing past the fresh window answers the stored copy without waiting",
      ).toEqual(["shop.GetCustomers"]);
      yield* test.settle;
      expect(seen.documents, "and reloads it in the background").toBe(2);
      expect(yield* listed(test)).toEqual(["shop.GetCustomers", "shop.PostRefunds"]);
      expect(seen.documents).toBe(2);
      seen.down = true;
      yield* test.advance("6 minutes");
      expect(yield* listed(test)).toEqual(["shop.GetCustomers", "shop.PostRefunds"]);
      yield* test.settle;
      expect(seen.documents).toBe(3);
      const logged = (yield* test.logs).map((line) => line.message).join("\n");
      expect(logged).toContain("failed, so the stored copy is used");
      expect(yield* listed(test)).toEqual(["shop.GetCustomers", "shop.PostRefunds"]);
      yield* test.settle;
      expect(seen.documents, "a failed reload is not tried again for 30 seconds").toBe(3);
      yield* test.advance("31 seconds");
      yield* listed(test);
      yield* test.settle;
      expect(seen.documents, "then it is").toBe(4);
      yield* test.advance("31 seconds");
      yield* listed(test);
      yield* test.settle;
      expect(seen.documents, "and after a second failure the wait doubles").toBe(4);
      yield* test.advance("30 seconds");
      yield* listed(test);
      yield* test.settle;
      expect(seen.documents).toBe(5);
      yield* test.advance("2 days");
      const refused = yield* listed(test);
      expect(refused[0]).toContain("the document's address answered 503");
      expect(seen.documents, "past the stale window the listing reloads inside its request").toBe(
        6,
      );
    }),
);

it.effect(
  "a YAML document lists as JSON does, and one whose aliases expand past the bound is refused",
  () =>
    Effect.gen(function* () {
      const yamlDocument = [
        "openapi: 3.1.0",
        "info: { title: Shop, version: 1.0.0 }",
        "servers: [{ url: 'https://api.shop.example.test/v1' }]",
        "paths:",
        "  /customers:",
        "    get:",
        "      operationId: GetCustomers",
        "      responses: { '200': { description: Customers } }",
      ].join("\n");
      const levels = ["a: &a [x, x, x, x, x, x, x, x, x, x]"];
      for (let level = 1; level < 9; level++) {
        const previous = String.fromCharCode(96 + level);
        const name = String.fromCharCode(97 + level);
        levels.push(
          `${name}: &${name} [${Array.from({ length: 10 }, () => `*${previous}`).join(", ")}]`,
        );
      }
      const bomb = `${yamlDocument}\nx-bomb:\n${levels.map((line) => `  ${line}`).join("\n")}`;
      const answering = (text: string) =>
        HttpClient.make((request) =>
          Effect.sync(() => HttpClientResponse.fromWeb(request, new Response(text))),
        );
      const fine = yield* Testing.make(app, {
        http: answering(yamlDocument),
        tokens: { "shop:ada": "t-ada" },
        print: "none",
      });
      expect(yield* listed(fine)).toEqual(["shop.GetCustomers"]);
      const refused = yield* Testing.make(app, {
        http: answering(bomb),
        tokens: { "shop:ada": "t-ada" },
        print: "none",
      });
      expect((yield* listed(refused))[0]).toContain(
        "the YAML document expands past 100 MB through its aliases",
      );
    }),
);
