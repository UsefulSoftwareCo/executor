import { expect, layer } from "@effect/vitest";
import { Effect, FileSystem, Path, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { checkReader, markers, plainFiles, readerFiles } from "../support/source-files-app.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const called = <A>(schema: Schema.Codec<A>) =>
  Schema.Struct({
    execution: Schema.Struct({
      ok: Schema.Literal(true),
      value: Schema.Struct({ ok: Schema.Literal(true), value: schema }),
    }),
  });

layer(TestLive, { excludeTestServices: true })("Local apps/source", (it) => {
  it.effect(scenarios.localAppsSource.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          mcp = yield* McpClient,
          evidence = yield* Evidence,
          fs = yield* FileSystem.FileSystem,
          path = yield* Path.Path;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const send = (method: "GET" | "POST" | "DELETE", route: string, payload?: unknown) =>
          session.send(method, route, payload, headers);
        const mark = markers();
        const deploy = (payload: Record<string, unknown>) =>
          Effect.gen(function* () {
            const deployed = yield* send("POST", "/v1/apps/deploy", { owner: "local", ...payload });
            expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
            return (yield* body(Deployed, deployed)).app;
          });
        const reader = yield* deploy({ name: "Source reader", files: readerFiles(mark, "first") });
        yield* Effect.addFinalizer(() =>
          send("DELETE", `/v1/apps/${reader.id}`).pipe(Effect.orDie),
        );
        const plain = yield* deploy({ name: "Source plain", files: plainFiles(mark) });
        yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${plain.id}`).pipe(Effect.orDie));

        const client = yield* mcp.connect(target.apiKey, "local-apps-source", { mode: "native" });
        const tool = <A>(step: string, name: string, input: unknown, schema: Schema.Codec<A>) =>
          Effect.gen(function* () {
            const result = yield* client.use(step, (client, signal) =>
              client.callTool(
                {
                  name: "call",
                  arguments: {
                    calls: { path: `tools[${JSON.stringify(reader.slug)}].${name}`, input },
                  },
                },
                undefined,
                { signal },
              ),
            );
            return (yield* Schema.decodeUnknownEffect(called(schema))(result.structuredContent))
              .execution.value.value;
          });
        yield* checkReader(tool, mark, "first");

        const builds = path.join(target.directory, "data", "apps-host", "builds");
        const stored = yield* fs.readDirectory(builds);
        const texts = yield* Effect.forEach(stored, (name) =>
          fs.readFileString(path.join(builds, name)),
        );
        yield* evidence.json("stored-builds.json", { builds, files: stored.length });
        expect(
          texts.some((text) => text.includes(mark.reader)),
          "the reader's build carries its served files (so the search below can find a marker)",
        ).toBe(true);
        expect(
          texts.some((text) => text.includes(mark.plain)),
          "an app that does not import apps/source carries none of its text files in its loaded code",
        ).toBe(false);
        expect(
          texts.some((text) => text.includes(mark.secret)),
          "a secret-named file is in no build",
        ).toBe(false);

        yield* deploy({ app: reader.id, files: readerFiles(mark, "second") });
        yield* checkReader(tool, mark, "second");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
