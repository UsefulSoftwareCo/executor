import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { viteConfig, withViteBuild } from "../support/vite-page.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import {
  localPageBuildWarnings,
  pageBuildSandbox,
  sandboxedPageBuildWait,
} from "../support/page-build-kernel.ts";
import { localPageRefusedBelowLandlock4 } from "../support/page-build-host.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String }),
  warnings: Schema.optional(
    Schema.Array(Schema.Struct({ code: Schema.String, message: Schema.String })),
  ),
});

const changingViteConfig = [
  'import { mkdir, rename, rm, writeFile } from "node:fs/promises";',
  "const unpackLikeAPackageManager = async (root) => {",
  '  await mkdir(root + "/tmp", { recursive: true });',
  '  await mkdir(root + "/kept", { recursive: true });',
  "  const end = Date.now() + 60_000;",
  "  for (let k = 0; Date.now() < end; k += 1) {",
  '    const made = root + "/tmp/.unpacking-" + k;',
  "    let at = made;",
  '    for (let depth = 0; depth < 16; depth += 1) { at += "/d"; await mkdir(at, { recursive: true }); await writeFile(at + "/f", "x"); }',
  '    await rename(made, root + "/kept/" + k);',
  '    if (k >= 20) await rm(root + "/kept/" + (k - 20), { recursive: true, force: true });',
  "  }",
  "};",
  'await Promise.all([1, 2, 3, 4, 5, 6].map((n) => unpackLikeAPackageManager(process.env.TMPDIR + "/changing-" + n)));',
  viteConfig,
].join("\n");

const examplePage = Effect.map(readAppDirectory("packages/apps-next/example"), withViteBuild);

layer(TestLive, { excludeTestServices: true })("Local page measured while it changes", (it) => {
  it.effect(
    scenarios.localAppsPageBuildMeasuredWhileChanging.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const sandbox = yield* pageBuildSandbox;
          if (!sandbox.builds) return yield* localPageRefusedBelowLandlock4(sandbox.abi ?? -1);
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const files = (yield* examplePage).map((file) =>
            file.path === "ui/vite.config.ts" ? { ...file, content: changingViteConfig } : file,
          );
          const started = Date.now();
          const deployed = yield* session.send(
            "POST",
            "/v1/apps/deploy",
            { owner: "local", name: "Page whose build keeps changing its directory", files },
            headers,
            sandboxedPageBuildWait,
          );
          yield* evidence.json("deploy.json", {
            ms: Date.now() - started,
            status: deployed.status,
            body: deployed.body,
          });
          expect(
            deployed.status,
            "a build whose directory changes while it is measured is measured, not refused: " +
              JSON.stringify(deployed.body),
          ).toBe(200);
          const answer = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            session
              .send("DELETE", `/v1/apps/${answer.app.id}`, undefined, headers)
              .pipe(Effect.ignore),
          );
          expect(answer.warnings, "the page is built").toEqual(yield* localPageBuildWarnings);
        }),
      ),
    { timeout: 10 * 60_000 },
  );
});
