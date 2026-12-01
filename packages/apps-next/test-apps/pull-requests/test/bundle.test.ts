import { fileURLToPath } from "node:url";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { build } from "esbuild";

const src = fileURLToPath(new URL("../../../src", import.meta.url));

const plain = `import { McpServer } from "apps";
import { Effect, Layer, Schema } from "effect";
import { McpProtocol, Tool, Toolkit } from "effect/ai";
const Ping = Tool.make("ping", { description: "pong", success: Schema.String });
const Tools = Toolkit.make(Ping);
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "p", version: "1", path: "/mcp", protocols: [McpProtocol.v2026_07_28] })),
);`;

const uses = `import { Accounts, Provider, Webhooks } from "apps";
import { Effect, Layer, Schema } from "effect";
const accounts = Accounts.declare({ user: { key: Provider.apiKey({ name: "K", label: "Key", hosts: ["k.test"] }) } });
export const app = Layer.mergeAll(Webhooks.make({
  account: accounts.user.key,
  path: "/hooks",
  state: Schema.Struct({}),
  signature: Webhooks.slackSignature,
  register: () => Effect.succeed({}),
  unregister: () => Effect.void,
  handle: () => Effect.void,
}));`;

const webhooksBytes = (contents: string) =>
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
      alias: { apps: `${src}/index.ts` },
    }),
  ).pipe(
    Effect.map((output) =>
      Object.values(output.metafile.outputs)
        .flatMap((file) => Object.entries(file.inputs))
        .filter(([input]) => input.endsWith("src/Webhooks.ts"))
        .reduce((total, [, input]) => total + input.bytesInOutput, 0),
    ),
  );

it.effect(
  "an app that does not use Webhooks carries none of it, and one that does carries it",
  () =>
    Effect.gen(function* () {
      expect(yield* webhooksBytes(plain)).toBe(0);
      expect(yield* webhooksBytes(uses)).toBeGreaterThan(1000);
    }),
  60_000,
);
