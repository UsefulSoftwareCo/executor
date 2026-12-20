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
  "shows-router-descriptions": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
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
            name: "Shelf",
            files: [
              { path: "index.ts", content: sources },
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
