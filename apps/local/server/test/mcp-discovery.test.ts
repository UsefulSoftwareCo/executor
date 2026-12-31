import { expect } from "@effect/vitest";
import { localHost, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./mcp-discovery.verifies.ts";

const Described = Schema.Struct({
  structuredContent: Schema.Struct({
    items: Schema.Array(Schema.Struct({ path: Schema.String, signature: Schema.String })),
  }),
});
const Found = Schema.Struct({
  structuredContent: Schema.Struct({
    items: Schema.Array(Schema.Struct({ path: Schema.String, description: Schema.String })),
  }),
});
const Called = <A>(value: Schema.Codec<A, unknown>) =>
  Schema.Struct({
    structuredContent: Schema.Struct({
      execution: Schema.Struct({ value: Schema.Struct({ value }) }),
    }),
  });
const Listed = Called(Schema.Array(Schema.Struct({ id: Schema.String, slug: Schema.String })));
const Source = Called(
  Schema.Struct({
    files: Schema.Array(Schema.Struct({ path: Schema.String, content: Schema.String })),
  }),
);
const Release = Schema.Struct({ version: Schema.String });

const sources = `import { defineApp, object, query, router } from "apps";

const list = query(
  { description: "List repositories.\\nReturns every linked source.", input: object({}) },
  async () => [],
);
const add = query({ description: "Check a repository.", input: object({}) }, async () => true);

export default defineApp({}, {
  tools: router({
    sources: router({ list, add }, {
      title: "Sources",
      description: "\\n  Add a repository before listing skills.  \\nExtra details.",
    }),
    skills: router({
      list: query({ description: "List skills.", input: object({}) }, async () => []),
    }, { description: "${"x".repeat(198)}😀more" }),
  }, { title: "Library", description: "Manage the library." }),
});
`;

const pages = `import { defineApp, object, query, router, string } from "apps";
import { liveOpenapiRouter } from "apps/openapi";

const operation = (operationId, summary, schema, body) => ({
  operationId,
  summary,
  ...(body === undefined
    ? {}
    : { requestBody: { required: true, content: { "application/json": { schema: body } } } }),
  responses: { "200": { description: "Done", content: { "application/json": { schema } } } },
});
const node = {
  type: "object",
  properties: null,
  oneOf: [
    { type: "object", required: ["words"], properties: { words: { type: "string" } } },
    { type: "object", required: ["image"], properties: { image: { type: "string" } } },
  ],
};
const document = {
  openapi: "3.0.3",
  info: { title: "Pages", version: "1" },
  servers: [{ url: "https://api.pages.test" }],
  paths: {
    "/content": {
      get: operation("getContent", "Read the chapter of a page", {
        type: "object",
        properties: { title: { type: "string" }, nodes: { type: "array", items: node } },
      }),
      post: operation("setContent", "Replace the chapter of a page", { type: "object" }, {
        type: "object",
        required: ["title"],
        properties: {
          title: { type: "string" },
          author: null,
          tags: { type: "array", items: null },
          layout: { type: "object", additionalProperties: null },
          theme: { type: "string", anyOf: null, oneOf: null, allOf: null },
        },
      }),
    },
  },
};
export default defineApp({}, async ({ cache, signal }) => ({
  tools: router({
    draft: query(
      { description: "Read the chapter of a draft", input: object({ draft: string() }) },
      async () => [],
    ),
    api: liveOpenapiRouter({
      source: { document },
      allowedOrigin: "https://api.pages.test",
      methods: {},
      securitySchemes: {},
      oauth: [],
      cache,
      signal,
      fetch: async () => Response.json({}),
    }),
  }),
}));
`;
const notes = `import { defineApp, object, query, router, string } from "apps";

export default defineApp({}, {
  tools: router({
    read: query(
      { description: "Read the chapter of a note", input: object({ note: string() }) },
      async () => [],
    ),
  }),
});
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

tests(declarations, {
  "describes-json-text-inputs": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const mcp = yield* host.mcp;
      const paths = ["tools.executor.accounts.listHealth", "tools.executor.accounts.health"];
      const result = yield* mcp.callTool("describe", { paths });
      expect(result).toMatchObject({ isError: false });
      const { items } = Schema.decodeUnknownSync(Described)(result).structuredContent;
      expect(items.map(({ path }) => path)).toEqual(paths);
      const [listHealth, health] = items.map(({ signature }) => signature.split("): Promise<")[0]);
      expect(listHealth).toBe(
        [
          "(input: {",
          "  query: {",
          "    /** @minLength 1 */",
          "    owner?: string,",
          "    /** JSON text of Array<{ account: string, app: string }>. Pass JSON.stringify(value). */",
          "    links: string,",
          "  },",
          "}",
        ].join("\n"),
      );
      expect(health).toContain(
        "    /** JSON text of Array<string>. Pass JSON.stringify(value). */\n    apps: string,",
      );
    }),
  "finds-an-apps-id-and-source": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      yield* deploy(host, "Notes", notes);
      const mcp = yield* host.mcp;
      const path = "tools.executor.appManagement.list";
      const searched = yield* mcp.callTool("search", { query: "list my apps id slug" });
      const { items } = (yield* Schema.decodeUnknownEffect(Found)(searched)).structuredContent;
      const found = items.find((item) => item.path === path);
      expect(found?.description).toMatch(/\bid\b.*appManagement\.source/u);
      expect(found?.description).not.toContain("…");
      const listed = yield* mcp.callTool("call", { calls: { path, input: {} } });
      const apps = (yield* Schema.decodeUnknownEffect(Listed)(listed)).structuredContent.execution
        .value.value;
      const app = apps.find(({ slug }) => slug === "notes")?.id;
      const read = yield* mcp.callTool("call", {
        calls: { path: "tools.executor.appManagement.source", input: { path: { app } } },
      });
      const { files } = (yield* Schema.decodeUnknownEffect(Source)(read)).structuredContent
        .execution.value.value;
      expect(files.find((file) => file.path === "index.ts")?.content).toBe(notes);
    }),
  "odd-schemas-affect-no-other-app": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      yield* deploy(host, "Pages", pages);
      yield* deploy(host, "Notes", notes);
      const mcp = yield* host.mcp;
      const expected = [
        ["tools.notes.read", /note: string/u],
        ["tools.pages.draft", /draft: string/u],
        ["tools.pages.api.content.getContent", /^/u],
        [
          "tools.pages.api.content.setContent",
          /title: string, author\?: unknown, tags\?: Array<unknown>, layout\?: \{ \[key: string\]: unknown \}, theme\?: string/u,
        ],
      ] as const;
      const paths = expected.map(([path]) => path);
      const search = { query: "chapter" };
      const searched = yield* mcp.callTool("search", search);
      const described = yield* mcp.callTool("describe", { paths });
      const program = yield* mcp.callTool("execute", {
        code: `return await tools.search(${JSON.stringify(search)});`,
      });
      expect(searched).toMatchObject({ isError: false });
      expect(described).toMatchObject({ isError: false });
      expect(program).toMatchObject({ structuredContent: { execution: { ok: true } } });
      const plain = (type = "") =>
        type
          .replace(/\/\*\*.*?\*\//gsu, "")
          .replace(/\s+/gu, " ")
          .replaceAll(", }", " }");
      const { items } = (yield* Schema.decodeUnknownEffect(Described)(described)).structuredContent;
      const signatures = new Map(items.map((item) => [item.path, plain(item.signature)]));
      for (const [path, type] of expected) {
        expect(searched).toHaveProperty(
          "structuredContent.items",
          expect.arrayContaining([
            expect.objectContaining({ path, input: expect.stringMatching(type) }),
          ]),
        );
        expect(program).toHaveProperty(
          "structuredContent.execution.value.items",
          expect.arrayContaining([expect.objectContaining({ path })]),
        );
        expect(signatures.get(path)).toMatch(type);
      }
      expect(signatures.get("tools.pages.api.content.getContent")).toMatch(
        /nodes\?: Array<.*words: string.*image: string/u,
      );
    }),
  "shows-router-descriptions": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      yield* deploy(host, "Shelf", sources);
      const mcp = yield* host.mcp;
      const path = "tools.shelf.sources.list";
      const search = yield* mcp.callTool("search", { namespace: "shelf" });
      const describe = yield* mcp.callTool("describe", {
        paths: [path, "tools.shelf.sources.add", "tools.shelf.skills.list"],
      });
      const namespaces = [
        {
          path: "tools.shelf",
          app: "Shelf",
          router: "Library",
          description: "Manage the library.",
        },
        {
          path: "tools.shelf.sources",
          app: "Shelf",
          router: "Sources",
          description: "Add a repository before listing skills.",
        },
        { path: "tools.shelf.skills", app: "Shelf", description: `${"x".repeat(198)}…` },
      ];
      for (const result of [search, describe]) {
        expect(result).toMatchObject({
          isError: false,
          structuredContent: { namespaces: expect.arrayContaining(namespaces) },
        });
        expect(result).toHaveProperty("structuredContent.namespaces.length", namespaces.length);
      }
      expect(search).toMatchObject({
        structuredContent: {
          items: expect.arrayContaining([
            expect.objectContaining({ path, description: "List repositories." }),
          ]),
        },
      });
      expect(describe).toMatchObject({
        structuredContent: {
          items: expect.arrayContaining([
            expect.objectContaining({
              path,
              description: "List repositories.\nReturns every linked source.",
            }),
          ]),
        },
      });
    }),
});
