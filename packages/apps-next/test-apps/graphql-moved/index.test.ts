import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { buildSchema, graphql } from "graphql";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as AccountIdentity from "../../src/internal/account-identity.ts";
import { appAt, flippingApp, linkedApp } from "./index.ts";

const schemas: Record<string, ReturnType<typeof buildSchema>> = {
  "old.example": buildSchema(`type Query { "Old books." oldBooks: [String!]! }`),
  "new.example": buildSchema(`type Query { "New books." newBooks: [String!]! }`),
};

const shelves: Record<string, ReturnType<typeof buildSchema>> = {
  "Bearer token-a": buildSchema(`type Query { "Account A's shelf." shelfA: [String!]! }`),
  "Bearer token-b": buildSchema(`type Query { "Account B's shelf." shelfB: [String!]! }`),
};

const revoked = new Set<string>();
const unavailable = new Set<string>();

const endpoints = HttpClient.make((request) =>
  Effect.gen(function* () {
    if (unavailable.has(new URL(request.url).host))
      return HttpClientResponse.fromWeb(request, new Response("down", { status: 503 }));
    if (revoked.has(request.headers["authorization"] ?? ""))
      return HttpClientResponse.fromWeb(request, new Response("revoked", { status: 401 }));
    const schema =
      new URL(request.url).pathname === "/shelf"
        ? shelves[request.headers["authorization"] ?? ""]
        : schemas[new URL(request.url).host];
    if (schema === undefined)
      return HttpClientResponse.fromWeb(request, new Response("unknown", { status: 404 }));
    const body =
      request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "{}";
    const { query } = JSON.parse(body) as { query: string };
    const result = yield* Effect.promise(() => graphql({ schema, source: query }));
    return HttpClientResponse.fromWeb(request, Response.json(result));
  }),
);

it.effect("a part moved to another endpoint lists that endpoint's fields, not the kept ones", () =>
  Effect.gen(function* () {
    const database = join(mkdtempSync(join(tmpdir(), "graphql-moved-")), "app.db");
    const before = yield* Testing.make(appAt("https://old.example/graphql"), {
      database,
      http: endpoints,
    });
    expect((yield* before.listTools({ as: "u1" })).map((tool) => tool.name)).toEqual([
      "library.query_oldBooks",
      "connect",
    ]);
    const after = yield* Testing.make(appAt("https://new.example/graphql"), {
      database,
      http: endpoints,
    });
    expect((yield* after.listTools({ as: "u1" })).map((tool) => tool.name)).toEqual([
      "library.query_newBooks",
      "connect",
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "a member who links another account in the part's slot lists that account's fields, not the ones kept for the first",
  () =>
    Effect.gen(function* () {
      const database = join(mkdtempSync(join(tmpdir(), "graphql-linked-")), "app.db");
      const first = yield* Testing.make(linkedApp, {
        database,
        http: endpoints,
        tokens: { "library:u1#account-a": "token-a" },
      });
      expect((yield* first.listTools({ as: "u1" })).map((tool) => tool.name)).toEqual([
        "shelf.query_shelfA",
      ]);
      const relinked = yield* Testing.make(linkedApp, {
        database,
        http: endpoints,
        tokens: { "library:u1#account-b": "token-b" },
      });
      expect((yield* relinked.listTools({ as: "u1" })).map((tool) => tool.name)).toEqual([
        "shelf.query_shelfB",
      ]);
    }).pipe(Effect.scoped),
);

const signed = (token: string, identity: string) => {
  const client = endpoints.pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(token)));
  AccountIdentity.remember(client, Effect.succeed(identity));
  return client;
};

it.effect(
  "a listing introspects with the same account whose identity it records, even when the slot changes between evaluations",
  () =>
    Effect.gen(function* () {
      const tested = yield* Testing.make(
        flippingApp(signed("token-a", "account-a"), signed("token-b", "account-b")),
        { http: endpoints },
      );
      const first = (yield* tested.listTools({ as: "u1" })).map((tool) => tool.name);
      const second = (yield* tested.listTools({ as: "u1" })).map((tool) => tool.name);
      expect(
        [first, second],
        "each listing's fields are its own account's, whichever account the slot gave it",
      ).toEqual([
        ["flip.query_shelfA", "connect"],
        ["flip.query_shelfB", "connect"],
      ]);
    }).pipe(Effect.scoped),
);

it.effect(
  "an account the endpoint rejected is reported as needing reconnection, not listed from the kept catalog",
  () =>
    Effect.gen(function* () {
      const tested = yield* Testing.make(linkedApp, {
        http: endpoints,
        tokens: { "library:u1#account-a": "token-a" },
      });
      expect((yield* tested.listTools({ as: "u1" })).map((tool) => tool.name)).toEqual([
        "shelf.query_shelfA",
      ]);
      revoked.add("Bearer token-a");
      const call = yield* tested.callTool("shelf.query_shelfA", {}, { as: "u1" });
      expect(call.isError, "the call the endpoint refused fails").toBe(true);
      const listed = yield* Effect.exit(tested.listTools({ as: "u1" }));
      expect(listed._tag, "the next listing does not answer as if all were well").toBe("Failure");
      expect(String(listed._tag === "Failure" ? listed.cause : "")).toContain("needs reconnecting");
    }).pipe(Effect.scoped),
);

it.effect("a call the endpoint answers with an error status says that the call failed", () =>
  Effect.gen(function* () {
    const tested = yield* Testing.make(appAt("https://old.example/graphql"), { http: endpoints });
    yield* tested.listTools({ as: "u1" });
    yield* Effect.acquireRelease(
      Effect.sync(() => unavailable.add("old.example")),
      () => Effect.sync(() => unavailable.delete("old.example")),
    );
    const called = yield* Effect.exit(tested.callTool("library.query_oldBooks", {}, { as: "u1" }));
    expect(JSON.stringify(called)).toContain(
      'Calling library.query_oldBooks on the GraphQL endpoint under \\"library\\" failed (unavailable)',
    );
  }).pipe(Effect.scoped),
);
