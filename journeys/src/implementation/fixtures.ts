import { Effect, FileSystem, Path, Schema } from "effect";
import type { CliDriver } from "@executor-js/lab";

export const greeterIndex = `import { defineApp, object, query, router, string } from "apps";

const greet = query(
  { description: "Greet someone by name", input: object({ name: string({ description: "Who to greet" }) }) },
  async (_ctx, { name }) => ({ greeting: \`Hello, \${name}!\` }),
);

export default defineApp({}, { tools: router({ greet }) });
`;

const Framework = Schema.Struct({ version: Schema.String });
const Created = Schema.Struct({
  id: Schema.String,
  slug: Schema.String,
  activeVersion: Schema.Null,
});

export const appFiles = (version: string) => ({
  "index.ts": greeterIndex,
  "package.json": `${JSON.stringify({ name: "greeter", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
});

export const writeFiles = (directory: string, files: Readonly<Record<string, string>>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    yield* fs.makeDirectory(directory, { recursive: true });
    for (const [name, content] of Object.entries(files))
      yield* fs.writeFileString(path.join(directory, name), content);
  }).pipe(Effect.orDie);

export const frameworkVersion = (cli: CliDriver) =>
  cli.run(["apps", "framework"]).pipe(
    Effect.flatMap((result) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Framework))(result.rawStdout),
    ),
    Effect.map((framework) => framework.version),
    Effect.orDie,
  );

export const createApp = (cli: CliDriver, name: string, directory: string) =>
  cli.run(["apps", "create", "--name", name, "--files", directory]).pipe(
    Effect.flatMap((result) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(result.rawStdout),
    ),
    Effect.orDie,
  );

export const addGreeter = (cli: CliDriver, name: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const version = yield* frameworkVersion(cli);
    const directory = path.join(cli.directory, name.toLowerCase());
    yield* writeFiles(directory, appFiles(version));
    return { ...(yield* createApp(cli, name, directory)), directory, version };
  });
