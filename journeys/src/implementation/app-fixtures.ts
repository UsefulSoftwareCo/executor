import type { CliDriver } from "@executor-js/lab";
import { Effect, FileSystem, Path, Schema } from "effect";
import { appFiles, frameworkVersion, greeterIndex } from "./fixtures.ts";

export const writeTree = (directory: string, files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(directory, name);
      yield* fs.makeDirectory(path.dirname(file), { recursive: true });
      yield* fs.writeFileString(file, content);
    }
  }).pipe(Effect.orDie);

export const greetingSkill = `---
name: greeting
description: How to greet someone with the Greeter app.
---

# Greeting

Call the greet tool with the person's name.
`;

export const greetingExamples = `# Examples

greet({ name: "Ada" })
`;

export const brokenIndex = `import { defineApp, router } from "apps";

export default defineApp({}, { tools: router({ greet: missingTool }) });
`;

const Saved = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String, activeVersion: Schema.String }),
});

export const sourceFiles = (
  version: string,
  options: { readonly skill?: boolean; readonly index?: string } = {},
) => ({
  ...appFiles(version),
  "index.ts": options.index ?? greeterIndex,
  ...(options.skill === true
    ? {
        "skills/greeting/SKILL.md": greetingSkill,
        "skills/greeting/examples.md": greetingExamples,
      }
    : {}),
});

export const deployApp = (
  cli: CliDriver,
  name: string,
  options: { readonly skill?: boolean } = {},
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const version = yield* frameworkVersion(cli);
    const directory = path.join(cli.directory, name.toLowerCase());
    yield* writeTree(directory, sourceFiles(version, options));
    const created = yield* cli.run(["apps", "create", "--name", name, "--files", directory]);
    const app = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Struct({ id: Schema.String, slug: Schema.String })),
    )(created.rawStdout);
    const deployed = yield* cli.run(["apps", "deploy", "--app", app.id, "--files", directory]);
    const saved = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Saved))(
      deployed.rawStdout,
    );
    return { ...app, version, directory, activeVersion: saved.app.activeVersion };
  }).pipe(Effect.orDie);

const SourceRead = Schema.Struct({
  revision: Schema.Struct({ commit: Schema.String }),
  files: Schema.Array(
    Schema.Struct({ path: Schema.String, content: Schema.optional(Schema.String) }),
  ),
});
const HistoryRead = Schema.Array(Schema.Struct({ commit: Schema.String, message: Schema.String }));
const Listing = Schema.Array(
  Schema.Struct({ id: Schema.String, activeVersion: Schema.NullOr(Schema.String) }),
);

export const readSource = (cli: CliDriver, app: string) =>
  cli.run(["apps", "source", "--app", app]).pipe(
    Effect.flatMap((result) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(SourceRead))(result.rawStdout),
    ),
    Effect.orDie,
  );

export const readHistory = (cli: CliDriver, app: string) =>
  cli.run(["apps", "history", "--app", app]).pipe(
    Effect.flatMap((result) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(HistoryRead))(result.rawStdout),
    ),
    Effect.orDie,
  );

export const activeVersion = (cli: CliDriver, app: string) =>
  cli.run(["apps", "list"], { unorderedBy: "slug", unsettled: "repository" }).pipe(
    Effect.flatMap((result) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Listing))(result.rawStdout),
    ),
    Effect.map((apps) => apps.find((entry) => entry.id === app)?.activeVersion ?? null),
    Effect.orDie,
  );

export const writeSnapshot = (
  cli: CliDriver,
  name: string,
  files: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const directory = path.join(cli.directory, name);
    yield* writeTree(directory, files);
    return directory;
  });
