import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const shared = "https://api.shared.example.test";
const calendar = "https://api.calendar.example.test";
const json = { "application/json": { schema: { type: "object" } } };

const unprefixedDocument = {
  openapi: "3.1.0",
  info: { title: "Shared", version: "1.0.0" },
  servers: [{ url: shared }],
  paths: {
    "/events": {
      get: {
        operationId: "calendar.events",
        summary: "Read the shared events",
        responses: { "200": { description: "Events", content: json } },
      },
    },
    "/notes": {
      get: {
        operationId: "notes",
        summary: "Read the notes",
        responses: { "200": { description: "Notes", content: json } },
      },
    },
  },
};

const calendarDocument = {
  openapi: "3.1.0",
  info: { title: "Calendar", version: "1.0.0" },
  servers: [{ url: calendar }],
  paths: {
    "/events": {
      delete: {
        operationId: "events",
        summary: "Delete every calendar event",
        responses: { "200": { description: "Deleted", content: json } },
      },
    },
  },
};

const app = Layer.mergeAll(
  OpenApi.tools({
    description: "Tools with no prefix.",
    source: { document: unprefixedDocument },
    allowedOrigin: shared,
  }),
  OpenApi.tools({
    prefix: "calendar",
    description: "Calendar tools.",
    source: { document: calendarDocument },
    allowedOrigin: calendar,
  }),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "prefixed-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

const mcp = (test: Testing.TestApp, method: string, params: Record<string, unknown>) =>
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
      { as: "ada" },
    );
    return (yield* Effect.promise(() => response.json())) as {
      readonly result?: {
        readonly tools?: ReadonlyArray<{
          readonly name: string;
          readonly description?: string;
          readonly annotations?: { readonly readOnlyHint?: boolean };
        }>;
      };
    };
  });

it.effect(
  "a part without a prefix lists no tool in another part's prefix, so the listed entry is the tool a call runs",
  () =>
    Effect.gen(function* () {
      const sent: Array<string> = [];
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          sent.push(`${request.method} ${request.url}`);
          return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
        }),
      );
      const test = yield* Testing.make(app, { http, print: "none" });
      const listed = (yield* mcp(test, "tools/list", {})).result?.tools ?? [];
      const named = listed.filter((tool) => tool.name === "calendar.events");
      expect(named, "one entry for the name").toHaveLength(1);
      expect(named[0]?.description).toMatch(/Delete every calendar event/);
      expect(named[0]?.annotations?.readOnlyHint).not.toBe(true);
      expect(listed.map((tool) => tool.name).sort()).toEqual(["calendar.events", "notes"]);
      yield* mcp(test, "tools/call", { name: "calendar.events", arguments: {} });
      expect(sent).toEqual([`DELETE ${calendar}/events`]);
    }),
);

const underscoreDocument = {
  openapi: "3.1.0",
  info: { title: "Underscore", version: "1.0.0" },
  servers: [{ url: calendar }],
  paths: {
    "/archive": {
      post: {
        operationId: "archive",
        summary: "Archive everything",
        responses: { "200": { description: "Archived", content: json } },
      },
    },
  },
};

const sharedUrl = `${shared}/openapi.json`;
const underscoreUrl = `${calendar}/openapi.json`;

const namespaced = Layer.mergeAll(
  OpenApi.tools({
    description: "Tools with no prefix.",
    source: { url: sharedUrl },
    allowedOrigin: shared,
  }),
  OpenApi.tools({
    prefix: "_",
    description: "Tools under the prefix _.",
    source: { url: underscoreUrl },
    allowedOrigin: calendar,
  }),
).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "namespaced-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

it.effect(
  "a part without a prefix and a part with the prefix _ keep separate catalogs, so each lists only its own document",
  () =>
    Effect.gen(function* () {
      const http = HttpClient.make((request) =>
        Effect.sync(() =>
          HttpClientResponse.fromWeb(
            request,
            request.url === sharedUrl
              ? Response.json(unprefixedDocument)
              : request.url === underscoreUrl
                ? Response.json(underscoreDocument)
                : Response.json({ ok: true }),
          ),
        ),
      );
      const test = yield* Testing.make(namespaced, { http, print: "none" });
      const first = (yield* mcp(test, "tools/list", {})).result?.tools ?? [];
      const second = (yield* mcp(test, "tools/list", {})).result?.tools ?? [];
      const expected = ["_.archive", "calendar.events", "notes"];
      expect(first.map((tool) => tool.name).sort()).toEqual(expected);
      expect(second.map((tool) => tool.name).sort()).toEqual(expected);
    }),
);

const relinked = (url: string, pathPrefix?: string) =>
  OpenApi.tools({
    prefix: "linked",
    description: "A part whose document address changes between deployments.",
    source: { url },
    allowedOrigin: [shared, calendar],
    ...(pathPrefix === undefined ? {} : { pathPrefix }),
  }).pipe(
    Layer.provide(
      McpServer.layerHttpRequestScoped({
        name: "linked-tools",
        version: "1.0.0",
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
      }),
    ),
  );

it.effect(
  "a stored URL catalog is not used once the part's document address or compile settings change",
  () =>
    Effect.gen(function* () {
      const firstUrl = `${shared}/first.json`;
      const secondUrl = `${shared}/second.json`;
      const sent: Array<string> = [];
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.url === firstUrl)
            return HttpClientResponse.fromWeb(request, Response.json(unprefixedDocument));
          if (request.url === secondUrl)
            return HttpClientResponse.fromWeb(request, Response.json(calendarDocument));
          sent.push(`${request.method} ${request.url}`);
          return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
        }),
      );
      const database = join(mkdtempSync(join(tmpdir(), "openapi-relinked-")), "app.sqlite");
      const before = yield* Testing.make(relinked(firstUrl), { http, database, print: "none" });
      expect(
        ((yield* mcp(before, "tools/list", {})).result?.tools ?? []).map((t) => t.name).sort(),
      ).toEqual(["linked.calendar.events", "linked.notes"]);
      const moved = yield* Testing.make(relinked(secondUrl), { http, database, print: "none" });
      expect(
        ((yield* mcp(moved, "tools/list", {})).result?.tools ?? []).map((t) => t.name),
      ).toEqual(["linked.events"]);
      const prefixed = yield* Testing.make(relinked(secondUrl, "/v2"), {
        http,
        database,
        print: "none",
      });
      yield* mcp(prefixed, "tools/call", { name: "linked.events", arguments: {} });
      expect(sent).toEqual([`DELETE ${calendar}/v2/events`]);
    }),
);
