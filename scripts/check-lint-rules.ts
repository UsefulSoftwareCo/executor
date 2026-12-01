import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Console, Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { fixtures } from "./check-lint-rules-fixtures.ts";

const Report = Schema.Struct({
  diagnostics: Schema.Array(Schema.Struct({ code: Schema.String, filename: Schema.String })),
});

NodeRuntime.runMain(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const root = path.dirname(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))));
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "executor-lint-rules-" });
    const files = fixtures.map((fixture, index) => ({
      fixture,
      file: path.join(directory, `fixture-${index}.ts`),
    }));
    yield* Effect.forEach(files, ({ fixture, file }) => fs.writeFileString(file, fixture.source));
    const rules = [...new Set(fixtures.map((fixture) => fixture.rule))];
    const config = path.join(directory, "oxlintrc.json");
    yield* fs.writeFileString(
      config,
      JSON.stringify({
        jsPlugins: [path.join(root, "scripts/oxlint-plugin.ts")],
        rules: Object.fromEntries(rules.map((rule) => [rule, "error"])),
      }),
    );
    const output = yield* processes
      .string(
        ChildProcess.make(
          path.join(root, "node_modules/.bin/oxlint"),
          ["-c", config, "-f", "json", ...files.map(({ file }) => file)],
          { cwd: directory, stdout: "pipe", stderr: "inherit" },
        ),
      )
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Report))));
    const ruleCode = (rule: string) => {
      const [plugin, name] = rule.split("/");
      return `${plugin}(${name})`;
    };
    const wrong = files.flatMap(({ fixture, file }) => {
      const reports = output.diagnostics.filter(
        (diagnostic) =>
          path.resolve(directory, diagnostic.filename) === file &&
          diagnostic.code === ruleCode(fixture.rule),
      ).length;
      return reports === fixture.reports
        ? []
        : [
            `${fixture.rule}, ${fixture.name}: expected ${fixture.reports} report(s), got ${reports}`,
          ];
    });
    if (wrong.length > 0) {
      yield* Console.error(
        [
          "The lint rules are wrong about these fixtures (scripts/check-lint-rules-fixtures.ts):",
          ...wrong.map((problem) => `  ${problem}`),
        ].join("\n"),
      );
      process.exitCode = 1;
      return;
    }
    yield* Console.log(
      `${rules.length} lint rule(s) report what ${fixtures.length} fixtures expect (${fixtures.filter((fixture) => fixture.reports > 0).length} flagged, ${fixtures.filter((fixture) => fixture.reports === 0).length} clean).`,
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
