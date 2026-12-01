import { fileURLToPath } from "node:url";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { build } from "esbuild";

const src = fileURLToPath(new URL("../../src", import.meta.url));

const plain = `import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
const Ping = Tool.make("ping", { description: "pong", success: Schema.String });
const Tools = Toolkit.make(Ping);
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "p", version: "1", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
);`;

const uses = `import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import { Layer } from "effect";
import { McpProtocol } from "effect/ai";
export const app = OpenApi.tools({ prefix: "s", description: "d", source: { url: "https://x.test/o.json" }, allowedOrigin: "https://api.x.test" }).pipe(
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "p", version: "1", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
);`;

const openapiInput =
  /internal\/openapi\/|node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?(?:yaml|js-yaml|@cfworker\/json-schema|swagger-client|@scalar\/[^/]+|openapi-server-url-templating)\//u;

const bundled = (contents: string) =>
  Effect.promise(() =>
    build({
      stdin: { contents, resolveDir: src, loader: "ts" },
      bundle: true,
      format: "esm",
      platform: "browser",
      conditions: ["workerd"],
      target: "es2022",
      minify: true,
      write: false,
      metafile: true,
      logLevel: "silent",
      external: ["cloudflare:*", "node:*"],
      alias: { apps: `${src}/index.ts`, "apps/openapi": `${src}/openapi.ts` },
    }),
  ).pipe(
    Effect.map((output) => ({
      bytes: output.outputFiles.reduce((total, file) => total + file.contents.length, 0),
      openapi: Object.keys(output.metafile.inputs).filter((input) => openapiInput.test(input)),
      openapiBytes: Object.values(output.metafile.outputs)
        .flatMap((emitted) => Object.entries(emitted.inputs))
        .filter(([input]) => openapiInput.test(input))
        .reduce((total, [, contribution]) => total + contribution.bytesInOutput, 0),
    })),
  );

it.effect(
  "an app that does not import apps/openapi carries none of it, and one that does carries it",
  () =>
    Effect.gen(function* () {
      const without = yield* bundled(plain);
      expect(without.openapi).toEqual([]);
      expect(without.openapiBytes).toBe(0);
      const withIt = yield* bundled(uses);
      expect(withIt.openapi.length).toBeGreaterThan(20);
      expect(withIt.openapiBytes).toBeGreaterThan(100_000);
      expect(withIt.bytes).toBeGreaterThan(without.bytes + 100_000);
    }),
  60_000,
);
