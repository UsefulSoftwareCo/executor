import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.read-only.example.test";
const ruleset = { $ref: "#/components/schemas/Ruleset" };
const content = { "application/json": { schema: ruleset } };

/** Cut down from Cloudflare's rulesets, whose create and answer share one schema. */
const document = {
  openapi: "3.1.0",
  info: { title: "Read-only", version: "1.0.0" },
  servers: [{ url: origin }],
  components: {
    schemas: {
      Stamp: { type: "string", readOnly: true },
      Ruleset: {
        type: "object",
        properties: {
          id: { type: "string", readOnly: true },
          version: { $ref: "#/components/schemas/Stamp" },
          name: { type: "string" },
        },
        required: ["id", "version", "name"],
      },
    },
  },
  paths: {
    "/rulesets": {
      post: {
        operationId: "rulesets.create",
        requestBody: { required: true, content },
        responses: { "200": { description: "The ruleset", content } },
      },
    },
  },
};

const app = OpenApi.tools({
  prefix: "api",
  description: "Operations whose requests share a schema with their answers.",
  source: { document },
  allowedOrigin: origin,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "read-only-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

it.effect(
  "a request leaves out read-only properties, and the listed input does not ask for them",
  () =>
    Effect.gen(function* () {
      const sent: Array<string> = [];
      const http = HttpClient.make((request) =>
        Effect.sync(() => {
          if (request.body._tag === "Uint8Array")
            sent.push(new TextDecoder().decode(request.body.body));
          return HttpClientResponse.fromWeb(
            request,
            Response.json({ id: "r-1", version: "1", name: "Block" }),
          );
        }),
      );
      const caller = { as: "ada" };
      const test = yield* Testing.make(app, { http, print: "none" });
      const tool = (yield* test.listTools(caller)).find(
        (entry) => entry.name === "api.rulesets.create",
      );
      expect(tool?.inputSchema).toHaveProperty("$defs.Ruleset.required", ["name"]);
      expect(tool?.outputSchema).toHaveProperty("$defs.Ruleset.required", [
        "id",
        "version",
        "name",
      ]);

      const created = yield* test.callTool(
        "api.rulesets.create",
        { body: { name: "Block" } },
        caller,
      );
      expect(created.isError, created.text).toBe(false);
      const refused = yield* test.callTool("api.rulesets.create", { body: { id: "r-1" } }, caller);
      expect(refused.isError).toBe(true);
      expect(sent).toEqual(['{"name":"Block"}']);
    }),
);
