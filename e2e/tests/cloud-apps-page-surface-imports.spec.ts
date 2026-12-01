import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { checkSurfaceImports } from "../support/page-surface-imports.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

layer(HostedLive, { excludeTestServices: true })("Cloud page surface imports", (it) => {
  it.effect(
    scenarios.cloudAppsPageSurfaceImports.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
            (file) => file.path === "package.json",
          );
          if (manifest === undefined)
            return yield* Effect.die(new Error("The example has no package.json"));
          const answers = yield* checkSurfaceImports(
            (label, files) =>
              Effect.gen(function* () {
                const created = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
                  name: `Surface ${label} ${randomUUID().slice(0, 8)}`,
                  files,
                });
                if (created.status === 200) {
                  const id = (created.body as { readonly id: string }).id;
                  yield* Effect.addFinalizer(() =>
                    Effect.ignore(api.request(actors.owner, "DELETE", `${prefix}/apps/${id}`)),
                  );
                }
                return { status: created.status, body: JSON.stringify(created.body) };
              }),
            manifest,
          );
          yield* evidence.json("surface-imports.json", answers);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    20 * 60_000,
  );
});
