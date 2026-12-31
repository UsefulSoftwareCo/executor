import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.overlapping.example.test";
const post = (operationId: string, schema: object) => ({
  post: {
    operationId,
    requestBody: { required: true, content: { "application/json": { schema } } },
    responses: { "200": { description: "OK" } },
  },
});

/** Cut down from Cloudflare's Access policies and Vercel's check sources, whose shapes overlap. */
const document = {
  openapi: "3.1.0",
  info: { title: "Overlapping", version: "1.0.0" },
  servers: [{ url: origin }],
  components: {
    schemas: {
      PolicyLink: {
        type: "object",
        properties: { id: { type: "string" }, precedence: { type: "integer" } },
      },
      InlinePolicy: {
        type: "object",
        properties: { name: { type: "string" }, decision: { enum: ["allow", "deny"] } },
        required: ["name", "decision"],
      },
    },
  },
  paths: {
    "/apps": post("apps.create", {
      type: "object",
      properties: {
        policies: {
          type: "array",
          items: {
            oneOf: [
              { $ref: "#/components/schemas/PolicyLink" },
              { type: "string" },
              { $ref: "#/components/schemas/InlinePolicy" },
            ],
          },
        },
      },
    }),
    "/checks": post("checks.create", {
      type: "object",
      properties: {
        source: {
          type: "object",
          oneOf: [
            { properties: { kind: { type: "string" } }, required: ["kind"] },
            {
              properties: { kind: { type: "string" }, provider: { enum: ["github"] } },
              required: ["kind", "provider"],
            },
          ],
        },
      },
    }),
  },
};

const app = OpenApi.tools({
  prefix: "api",
  description: "Operations whose accepted shapes overlap.",
  source: { document },
  allowedOrigin: origin,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "overlapping-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

it.effect(
  "a value that several oneOf alternatives accept is sent, and one that none does is not",
  () =>
    Effect.gen(function* () {
      const sent: Array<string> = [];
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.body._tag === "Uint8Array")
            sent.push(new TextDecoder().decode(request.body.body));
          return HttpClientResponse.fromWeb(request, Response.json({ ok: true }));
        }),
      );
      const test = yield* Testing.make(app, { http, print: "none" });
      const call = (name: string, body: unknown) =>
        test.callTool(`api.${name}`, { body }, { as: "ada" });

      const policies = { policies: [{ name: "Staff", decision: "allow" }, { id: "p-1" }] };
      const check = { source: { kind: "git-provider", provider: "github" } };
      for (const [name, body] of [
        ["apps.create", policies],
        ["checks.create", check],
      ] as const) {
        const called = yield* call(name, body);
        expect(called.isError, called.text).toBe(false);
      }
      expect(sent.map((body) => JSON.parse(body))).toEqual([policies, check]);

      const refused = yield* call("apps.create", { policies: [{ id: 7, name: "Staff" }] });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("does not fit api.apps.create");
      expect(sent).toHaveLength(2);
    }),
);
