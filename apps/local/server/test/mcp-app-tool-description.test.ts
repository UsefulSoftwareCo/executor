import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./mcp-app-tool-description.verifies.ts";

const Release = Schema.Struct({ version: Schema.String });
const Listed = Schema.Struct({
  result: Schema.Struct({
    tools: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        description: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
});

const described = `import { defineApp, object, query, router } from "apps";

export default defineApp({}, {
  tools: router({
    list: query({ description: "List books.", input: object({}) }, async () => []),
  }, { description: "\\n  Manage the library  \\rShelf the returned copies." }),
});
`;

const undescribed = `import { defineApp, object, query, router } from "apps";

export default defineApp({}, {
  tools: router({
    read: query({ description: "Read a note.", input: object({}) }, async () => []),
  }),
});
`;

const long = `import { defineApp, object, query, router } from "apps";

export default defineApp({}, {
  tools: router({
    ping: query({ description: "Ping.", input: object({}) }, async () => true),
  }, { description: "${"x".repeat(198)}😀more" }),
});
`;

const describedByItsApiDocument = `import { defineApp } from "apps";
import { liveOpenapiRouter } from "apps/openapi";

export default defineApp({}, async ({ cache, signal }) => ({
  tools: liveOpenapiRouter({
    source: {
      document: {
        openapi: "3.0.3",
        info: { title: "Pages", version: "1", description: "Publish web pages.\\nSecond line." },
        servers: [{ url: "https://api.pages.test" }],
        paths: {
          "/content": {
            get: {
              operationId: "getContent",
              summary: "Read a page",
              responses: { "200": { description: "Done" } },
            },
          },
        },
      },
    },
    allowedOrigin: "https://api.pages.test",
    methods: {},
    securitySchemes: {},
    oauth: [],
    cache,
    signal,
    fetch: async () => Response.json({}),
  }),
}));
`;

const deploy = (host: Effect.Success<typeof localHost>, name: string, source: string) =>
  Effect.gen(function* () {
    const http = yield* host.http();
    const { version } = yield* http.get("/api/framework/release").pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Release)),
      Effect.scoped,
    );
    const deployed = yield* http
      .execute(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/v1/apps/deploy"), {
          owner: "local",
          name,
          files: [
            { path: "index.ts", content: source },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "app",
                private: true,
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        }),
      )
      .pipe(
        Effect.flatMap((response) =>
          response.text.pipe(Effect.map((text) => ({ status: response.status, text }))),
        ),
        Effect.scoped,
      );
    expect(deployed.status, deployed.text).toBe(200);
  });

const payload = (text: string, contentType: string) => {
  if (!contentType.includes("text/event-stream")) return text;
  const data = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trim());
  return data.at(-1) ?? "";
};

const perAppTools = (host: Effect.Success<typeof localHost>) =>
  Effect.gen(function* () {
    const http = yield* host.http();
    const send = (body: unknown, session: string | undefined) =>
      http
        .execute(
          HttpClientRequest.post("/mcp?tool_mode=per-app").pipe(
            HttpClientRequest.setHeaders({
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2025-06-18",
              ...(session === undefined ? {} : { "mcp-session-id": session }),
            }),
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
        )
        .pipe(
          Effect.flatMap((response) =>
            response.text.pipe(
              Effect.map((text) => ({
                session: response.headers["mcp-session-id"] ?? session,
                text: payload(text, response.headers["content-type"] ?? ""),
                status: response.status,
              })),
            ),
          ),
          Effect.scoped,
        );
    const initialized = yield* send(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "executor-lab", version: "0" },
        },
      },
      undefined,
    );
    expect(initialized.status).toBe(200);
    yield* send({ jsonrpc: "2.0", method: "notifications/initialized" }, initialized.session);
    const listed = yield* send(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      initialized.session,
    );
    expect(listed.status).toBe(200);
    return Schema.decodeUnknownSync(Schema.fromJsonString(Listed))(listed.text).result.tools;
  });

const toolNamed = (
  tools: ReadonlyArray<{ readonly name: string; readonly description?: string }>,
  name: string,
) => {
  const tool = tools.find((candidate) => candidate.name === name);
  expect(tool, tools.map((candidate) => candidate.name).join(", ")).toBeDefined();
  return tool?.description ?? "";
};

tests(declarations, {
  "shows-root-description": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      yield* deploy(host, "Shelf", described);
      yield* deploy(host, "Long", long);
      yield* deploy(host, "Pages", describedByItsApiDocument);
      for (const listing of ["evaluated now", "saved by the first"]) {
        const tools = yield* perAppTools(host);
        expect(toolNamed(tools, "shelf"), listing).toBe(
          "Live Shelf: Manage the library. list(). Pass { operation, input }, or {} to list tools. For the next page, pass the returned next as input.",
        );
        expect(toolNamed(tools, "pages"), listing).toMatch(
          /^Live Pages: Publish web pages\. content\.getContent\(/u,
        );
        expect(toolNamed(tools, "long"), listing).toBe(
          `Live Long: ${"x".repeat(198)}… ping(). Pass { operation, input }, or {} to list tools. For the next page, pass the returned next as input.`,
        );
      }
    }),
  "keeps-description-without-app-text": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      yield* deploy(host, "Notes", undescribed);
      const tools = yield* perAppTools(host);
      const notes = toolNamed(tools, "notes");
      expect(notes).toBe(
        "Live Notes: read(). Pass { operation, input }, or {} to list tools. For the next page, pass the returned next as input.",
      );
    }),
});
