import { layer } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api } from "../support/api.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { checkSurfaceImports } from "../support/page-surface-imports.ts";
import { Target } from "../support/platform.ts";

layer(TestLive, { excludeTestServices: true })("Local page surface imports", (it) => {
  it.effect(scenarios.localAppsPageSurfaceImports.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
          (file) => file.path === "package.json",
        );
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const answers = yield* checkSurfaceImports(
          (label, files) =>
            Effect.gen(function* () {
              const created = yield* session.send(
                "POST",
                "/v1/apps/deploy",
                { owner: "local", name: `Surface ${label} ${randomUUID().slice(0, 8)}`, files },
                headers,
              );
              if (created.status === 200) {
                const id = (created.body as { readonly app: { readonly id: string } }).app.id;
                yield* Effect.addFinalizer(() =>
                  session.send("DELETE", `/v1/apps/${id}`, undefined, headers).pipe(Effect.ignore),
                );
              }
              return { status: created.status, body: JSON.stringify(created.body) };
            }),
          manifest,
        );
        yield* evidence.json("surface-imports.json", answers);
      }),
    ),
  );
});
