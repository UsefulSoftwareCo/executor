import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const probe = (module: string) => `import { ConfigProvider, Effect } from "effect";
import { recheckAfterForTestSetting } from ${JSON.stringify(module)};

const run = async (env) => {
  const result = await Effect.runPromise(
    Effect.result(recheckAfterForTestSetting).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env)))),
  );
  return result._tag === "Success"
    ? { ok: result.success }
    : { refused: result.failure._tag, message: String(result.failure.message) };
};
console.log(JSON.stringify({
  onProduction: await run({ ALCHEMY_STAGE: "v2", EXECUTOR_APPS_RECHECK_AFTER_FOR_TEST_MS: "4000" }),
  onTestStage: await run({ ALCHEMY_STAGE: "test-e2e-probe", EXECUTOR_APPS_RECHECK_AFTER_FOR_TEST_MS: "4000" }),
  unset: await run({ ALCHEMY_STAGE: "v2" }),
}));
`;

const Answer = Schema.Struct({
  ok: Schema.optional(Schema.Unknown),
  refused: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});
const Results = Schema.Struct({ onProduction: Answer, onTestStage: Answer, unset: Answer });

it.live(
  "Cloud's account re-check test hook is refused at deploy on any stage that is not a test stage, as the other test hooks are, and sets nothing when unset",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = yield* fs.makeTempDirectoryScoped({
        directory: path.resolve("apps/hosted/cloud"),
        prefix: ".recheck-hook-probe-",
      });
      const file = path.join(directory, "probe.ts");
      yield* fs.writeFileString(
        file,
        probe(path.resolve("apps/hosted/cloud/src/infrastructure/apps-platform.ts")),
      );
      const child = yield* processes.spawn(
        ChildProcess.make("bun", [file], { cwd: path.resolve("apps/hosted/cloud") }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      expect(code, stderr).toBe(0);
      const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Results))(
        stdout.trim().split("\n").at(-1) ?? "",
      );
      expect(seen.onProduction.refused, "refused off a test stage").toBe("DeploySettingRejected");
      expect(seen.onProduction.message).toContain("It is set only on test stages");
      expect(seen.onTestStage, "a test stage may set it").toEqual({ ok: 4000 });
      expect(seen.unset, "nothing is set when unset").toEqual({});
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
);
