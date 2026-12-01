import { layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { selfHostAppsHost } from "../support/google-apps.ts";
import { checkReader, markers, readerFiles } from "../support/source-files-app.ts";

layer(HostedLive, { excludeTestServices: true })("Self-host apps/source", (it) => {
  it.effect(scenarios.selfHostAppsSource.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const agent = yield* selfHostAppsHost("self-host-apps-source");
        const mark = markers();
        const app = yield* agent.deploy("Deploy the source reader", {
          name: "Source reader",
          files: readerFiles(mark, "first"),
        });
        yield* Effect.addFinalizer(() => agent.removeApp(app).pipe(Effect.orDie));
        const tool = <A>(step: string, name: string, input: unknown, schema: Schema.Codec<A>) =>
          agent.succeeded(schema)(step, app.slug, name, input);
        yield* checkReader(tool, mark, "first");
        yield* agent.deploy("Redeploy the source reader", {
          app: app.id,
          files: readerFiles(mark, "second"),
        });
        yield* checkReader(tool, mark, "second");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
