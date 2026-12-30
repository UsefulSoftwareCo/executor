import { describe, expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const origin = "https://api.config.example.test";

const yamlMedia = [
  { type: "application/yaml", operation: "PutYaml", path: "/yaml" },
  { type: "application/x-yaml", operation: "PutXYaml", path: "/x-yaml" },
  { type: "application/vnd.config+yaml", operation: "PutVendorYaml", path: "/vendor-yaml" },
  { type: "APPLICATION/X-YAML; charset=utf-8", operation: "PutParamYaml", path: "/param-yaml" },
] as const;

const exchange = (type: string, operationId: string) => ({
  put: {
    operationId,
    requestBody: { required: true, content: { [type]: { schema: { type: "string" } } } },
    responses: {
      "200": {
        description: "The stored text",
        content: { [type]: { schema: { type: "string" } } },
      },
    },
  },
});

const document = {
  openapi: "3.1.0",
  info: { title: "Config", version: "1.0.0" },
  servers: [{ url: origin }],
  paths: {
    ...Object.fromEntries(
      yamlMedia.map(({ type, operation, path }) => [path, exchange(type, operation)]),
    ),
    "/environments/{name}": {
      patch: {
        operationId: "UpdateEnvironment",
        parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" } }],
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { type: "object" } },
            "application/x-yaml": { schema: { type: "string" } },
          },
        },
        responses: {
          "200": {
            description: "The environment definition",
            content: { "application/x-yaml": { schema: { type: "string" } } },
          },
        },
      },
    },
    "/blob": exchange("application/octet-stream", "PutBlob"),
  },
};

const app = OpenApi.tools({
  prefix: "config",
  description: "A configuration service.",
  source: { document },
  allowedOrigin: origin,
  approval: () => undefined,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "config-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

interface Received {
  readonly method: string;
  readonly path: string;
  readonly contentType: string | undefined;
  readonly body: string;
}

const echo = () => {
  const received: Array<Received> = [];
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const web = yield* HttpClientRequest.toWeb(request).pipe(Effect.orDie);
      const bytes = yield* Effect.promise(() => web.arrayBuffer());
      const contentType = web.headers.get("content-type") ?? undefined;
      received.push({
        method: request.method,
        path: new URL(request.url).pathname,
        contentType,
        body: new TextDecoder().decode(bytes),
      });
      return HttpClientResponse.fromWeb(
        request,
        new Response(bytes, { headers: { "content-type": contentType ?? "text/plain" } }),
      );
    }),
  );
  return { received, http };
};

const definition = "values:\n  greeting: hello\n  # a comment YAML keeps\n  list: [a, b]\n";

interface Shape {
  readonly type?: string;
  readonly contentEncoding?: string;
  readonly enum?: ReadonlyArray<string>;
  readonly properties?: Readonly<Record<string, Shape>>;
  readonly anyOf?: ReadonlyArray<Shape>;
}

const bodyUnder = (input: Shape | undefined, type: string) =>
  input?.anyOf?.find((branch) => branch.properties?.["contentType"]?.enum?.includes(type))
    ?.properties?.["body"];

const listedTool = (test: Testing.TestApp, name: string) =>
  Effect.map(test.listTools({ as: "ada" }), (tools) => {
    const tool = tools.find((tool) => tool.name === name);
    expect(tool).toBeDefined();
    return {
      inputSchema: tool?.inputSchema as Shape,
      outputSchema: tool?.outputSchema as Shape | undefined,
    };
  });

describe("YAML request and response bodies are text", () => {
  for (const { type, operation, path } of yamlMedia)
    it.effect(`${type}: the tool takes the body as a string and returns the response as text`, () =>
      Effect.gen(function* () {
        const { received, http } = echo();
        const test = yield* Testing.make(app, { http, print: "none" });
        const tool = yield* listedTool(test, `config.${operation}`);
        expect(bodyUnder(tool.inputSchema, type), "the body is text, not base64").toEqual({
          type: "string",
        });
        expect(tool.outputSchema, "the result is text, not a { base64 } file").toBeUndefined();

        const called = yield* test.callTool(
          `config.${operation}`,
          { body: definition },
          { as: "ada" },
        );
        expect(called.errors).toEqual([]);
        expect(called.isError).toBe(false);
        expect(received).toEqual([
          { method: "PUT", path, contentType: expect.stringMatching(/yaml/i), body: definition },
        ]);
        expect(received[0]?.contentType?.toLowerCase()).toBe(type.toLowerCase());
        expect(called.text, "the response is the YAML text").toBe(definition);
        expect(called.structured, "the response is not a { base64 } file").toBeUndefined();
      }).pipe(Effect.scoped),
    );

  it.effect(
    "an operation that takes JSON or YAML sends a YAML body as written when the caller picks YAML",
    () =>
      Effect.gen(function* () {
        const { received, http } = echo();
        const test = yield* Testing.make(app, { http, print: "none" });
        yield* listedTool(test, "config.UpdateEnvironment");
        const called = yield* test.callTool(
          "config.UpdateEnvironment",
          { path: { name: "prod" }, contentType: "application/x-yaml", body: definition },
          { as: "ada" },
        );
        expect(called.errors).toEqual([]);
        expect(called.isError).toBe(false);
        expect(received).toEqual([
          {
            method: "PATCH",
            path: "/environments/prod",
            contentType: "application/x-yaml",
            body: definition,
          },
        ]);
        expect(called.text).toBe(definition);
        expect(called.structured).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.effect("binary media still takes and returns base64", () =>
    Effect.gen(function* () {
      const { received, http } = echo();
      const test = yield* Testing.make(app, { http, print: "none" });
      const tool = yield* listedTool(test, "config.PutBlob");
      expect(bodyUnder(tool.inputSchema, "application/octet-stream")?.contentEncoding).toBe(
        "base64",
      );
      expect(tool.outputSchema?.anyOf?.[0]?.properties?.["base64"]).toBeDefined();
      const bytes = "AAEC/w==";
      const called = yield* test.callTool("config.PutBlob", { body: bytes }, { as: "ada" });
      expect(called.errors).toEqual([]);
      expect(called.isError).toBe(false);
      expect(received[0]?.contentType).toBe("application/octet-stream");
      expect(called.structured).toEqual({ base64: bytes, contentType: "application/octet-stream" });
    }).pipe(Effect.scoped),
  );
});
