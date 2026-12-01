import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Together = Schema.Struct({ text: Schema.String, created: Schema.Number });

const togetherApp = `import { Effect, FileSystem, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Together = Tool.make("together", {
  description: "Changes one file from many calls at once and reads what is left",
  success: Schema.Struct({ text: Schema.String, created: Schema.Number }),
  dependencies: [FileSystem.FileSystem],
}).annotate(Tool.Readonly, true)

const Tools = Toolkit.make(Together)

const ToolsLive = Tools.toLayer({
  together: () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* fs.writeFileString("/log.txt", "")
      yield* Effect.forEach(
        "abcdefghij".split(""),
        (letter) => fs.writeFileString("/log.txt", letter, { flag: "a" }),
        { concurrency: "unbounded", discard: true },
      )
      const created = yield* Effect.forEach(
        [1, 2, 3, 4, 5],
        (n) => Effect.result(fs.writeFileString("/once.txt", String(n), { flag: "wx" })),
        { concurrency: "unbounded" },
      )
      return {
        text: yield* fs.readFileString("/log.txt"),
        created: created.filter((result) => result._tag === "Success").length,
      }
    }).pipe(Effect.orDie),
})

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "files-together",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
)

export const app = Layer.mergeAll(Mcp)
`;

layer(TestLive, { excludeTestServices: true })("An app's files changed at once", (it) => {
  it.effect(
    scenarios.localAppsFilesTogether.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            mcp = yield* McpClient,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const deployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            {
              owner: "local",
              name: "Files together",
              files: [
                {
                  path: "package.json",
                  content: JSON.stringify({
                    name: "files-together",
                    private: true,
                    type: "module",
                    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
                  }),
                },
                { path: "index.ts", content: togetherApp },
              ],
            },
            headers,
          );
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
          );
          const client = yield* mcp.connect(target.apiKey, "local-apps-files-together");
          const result = yield* client.use("change one file at once", (client, signal) =>
            client.callTool(
              {
                name: "call",
                arguments: {
                  calls: { path: `tools[${JSON.stringify(app.slug)}].together`, input: {} },
                },
              },
              undefined,
              { signal },
            ),
          );
          yield* evidence.json("together.json", result);
          const content = JSON.stringify(result.structuredContent ?? result.content);
          const found = /\{[^{}]*"text":"[^"]*"[^{}]*"created":\d+[^{}]*\}/u.exec(content);
          expect(found, content).not.toBeNull();
          const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Together))(
            found![0],
          );
          expect([...seen.text].sort().join(""), "ten appends to one file at once all arrive").toBe(
            "abcdefghij",
          );
          expect(seen.created, "of five exclusive creates at once, exactly one succeeds").toBe(1);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    180_000,
  );
});
