import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Config, Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { fileURLToPath } from "node:url";
import declarations from "./apps-publish-guard.verifies.ts";

const guard = fileURLToPath(
  new URL("../../packages/apps/scripts/check-publish.mjs", import.meta.url),
);

const beforePublish = (args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "apps-publish-guard-" });
      yield* fs.copyFile(guard, path.join(root, "check-publish.mjs"));
      yield* fs.writeFileString(
        path.join(root, "package.json"),
        JSON.stringify({
          name: "apps",
          version: "0.0.1-beta.1",
          type: "module",
          publishConfig: { access: "public", tag: "beta" },
          scripts: { prepublishOnly: "node check-publish.mjs" },
        }),
      );
      const child = yield* processes.spawn(
        ChildProcess.make("npm", ["run", "prepublishOnly", "--tag", "beta", ...args], {
          cwd: root,
          env: {
            PATH: yield* Config.String("PATH"),
            HOME: root,
            NPM_CONFIG_UPDATE_NOTIFIER: "false",
            ...env,
          },
          extendEnv: false,
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { code: Number(code), output: `${stdout}\n${stderr}` };
    }),
  ).pipe(Effect.provide(NodeServices.layer));

const npm = "https://registry.npmjs.org";

tests(declarations, {
  "a-publish-by-hand-is-refused": property(
    { port: Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65_535 })) },
    ({ port }) =>
      Effect.gen(function* () {
        const rehearsal = `http://127.0.0.1:${port}`;
        const byHand = yield* Effect.all(
          [
            beforePublish([]),
            beforePublish(["--registry", npm]),
            beforePublish(["--registry", npm], { npm_config_registry: rehearsal }),
            beforePublish(["--registry", `http://127.0.0.1.example.com:${port}`]),
            beforePublish(["--registry", `ftp://127.0.0.1:${port}`]),
            beforePublish(["--registry", rehearsal, "--scope", "@sample"]),
            beforePublish([], { npm_config_registry: rehearsal, NPM_CONFIG_REGISTRY: npm }),
            beforePublish([], { npm_config_registry: "" }),
          ],
          { concurrency: 2 },
        );
        for (const run of byHand) {
          expect(run.output).toContain("Publish apps through the release workflow");
          expect(run.code).not.toBe(0);
        }
        const workflow = yield* beforePublish(["--registry", npm], { GITHUB_ACTIONS: "true" });
        expect(workflow).toMatchObject({ code: 0 });
        const rehearsed = yield* beforePublish(["--registry", rehearsal]);
        expect(rehearsed).toMatchObject({ code: 0 });
      }),
    { runs: 3 },
  ),
});
