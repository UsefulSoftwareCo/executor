import { Effect, Path, Schema } from "effect";
import type { CliDriver } from "@executor-js/lab";
import { frameworkVersion, writeFiles } from "../../src/implementation/fixtures.ts";

const notebookIndex = (account: boolean) => `import {
  defineApp,
  defineProvider,
  mutation,
  number,
  object,
  ProviderError,
  query,
  router,
  secrets,
  string,
  userInterval,
  workflow,
} from "apps";
import { always } from "apps/operations/approval";

const service = defineProvider({
  name: "Notebook service",
  auth: {
    token: secrets({
      label: "Notebook token",
      guide: "Ask the notebook's keeper for a token. Tokens that start with good are accepted.",
      fields: object({ token: string({ description: "The token the keeper gave you" }) }),
    }),
  },
  health: async ({ account }) => {
    if (!String(account.fields.token).startsWith("good"))
      throw new ProviderError({ reason: "unauthorized", status: 401 });
  },
});

const requirements = ${account ? "{ user: { accounts: { notebook: service } } }" : "{}"};

const list = query(
  { description: "List the notes in the notebook", input: object({}) },
  async (ctx) => ctx.sql.exec("SELECT message FROM notes ORDER BY created_at, message").toArray(),
);

const record = mutation(
  { description: "Write a note into the notebook", input: object({ message: string({ description: "The note" }) }), approval: always() },
  async (ctx, input) => {
    ctx.sql.exec("INSERT INTO notes (message, created_at) VALUES (?, ?)", input.message, Date.now());
    return { saved: input.message };
  },
);

const double = query(
  { description: "Double a number", input: object({ value: number({ description: "The number" }) }) },
  async (_ctx, input) => ({ value: input.value * 2 }),
);

const refuse = query(
  { description: "Ask the notebook for something it refuses", input: object({}) },
  async () => {
    throw new Error("The notebook is closed today.");
  },
);

const tally = workflow(
  { input: object({ count: number({ description: "How many to tally" }) }) },
  async (_ctx, input) => ({ tallied: input.count }),
);

const wait = workflow({ input: object({}) }, async (ctx) => {
  await ctx.step.sleep("wait a day", "1 day");
  return { waited: true };
});

export default defineApp(requirements, {
  tools: router({ list, record, double, refuse }),
  schedules: {
    heartbeat: userInterval({ minutes: 5 }, record, { message: "Heartbeat" }),
  },
  workflows: { tally, wait },
});
`;

export const notebookMigration = `CREATE TABLE notes (message TEXT NOT NULL, created_at INTEGER NOT NULL);
`;

const Created = Schema.Struct({ id: Schema.String, slug: Schema.String });

export const notebookFiles = (version: string, account: boolean) => ({
  "index.ts": notebookIndex(account),
  "migrations/0001_notes.sql": notebookMigration,
  "package.json": `${JSON.stringify({ name: "notebook", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
});

export const addSource = (
  cli: CliDriver,
  options: {
    readonly name: string;
    readonly files: Readonly<Record<string, string>>;
    readonly deploy: boolean;
  },
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const directory = path.join(cli.directory, options.name.toLowerCase());
    for (const name of Object.keys(options.files))
      yield* writeFiles(path.join(directory, path.dirname(name)), {});
    yield* writeFiles(directory, options.files);
    const created = yield* cli.run([
      "apps",
      "create",
      "--name",
      options.name,
      "--files",
      directory,
    ]);
    const app = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(
      created.rawStdout,
    ).pipe(Effect.orDie);
    if (options.deploy) {
      const deployed = yield* cli.run(["apps", "deploy", "--app", app.id, "--files", directory]);
      if (deployed.exitCode !== 0)
        return yield* Effect.die(new Error(`${options.name} did not deploy: ${deployed.stderr}`));
    }
    return { ...app, directory };
  });

export const addNotebook = (
  cli: CliDriver,
  options: { readonly name: string; readonly deploy: boolean; readonly account: boolean },
) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name: options.name,
      files: notebookFiles(version, options.account),
      deploy: options.deploy,
    });
  });

export const addBlank = (cli: CliDriver, name: string) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name,
      deploy: true,
      files: {
        "index.ts": `import { defineApp, router } from "apps";\n\nexport default defineApp({}, { tools: router({}) });\n`,
        "package.json": `${JSON.stringify({ name: name.toLowerCase(), private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
      },
    });
  });

export const addBroken = (cli: CliDriver, name: string) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name,
      deploy: true,
      files: {
        "index.ts": `import { defineApp } from "apps";\n\nexport default defineApp({}, async () => {\n  throw new Error("The archive is being rebuilt.");\n});\n`,
        "package.json": `${JSON.stringify({ name: name.toLowerCase(), private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
      },
    });
  });

const tallyIndex = `import { defineApp, mutation, object, query, router } from "apps";
import { always } from "apps/operations/approval";

const total = (ctx) => ctx.sql.exec("SELECT COUNT(*) AS total FROM marks").one().total;

const add = mutation({ description: "Add one mark to the tally", input: object({}) }, async (ctx) => {
  ctx.sql.exec("INSERT INTO marks (at) VALUES (?)", Date.now());
  return { total: total(ctx) };
});

const count = query({ description: "Count the marks on the tally", input: object({}) }, async (ctx) => ({
  total: total(ctx),
}));

const confirm = mutation(
  { description: "Confirm the tally", input: object({}), approval: always() },
  async (ctx) => ({ confirmed: total(ctx) }),
);

export default defineApp({}, { tools: router({ add, count, confirm }) });
`;

export const addTally = (cli: CliDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name: "Tally",
      deploy: true,
      files: {
        "index.ts": tallyIndex,
        "migrations/0001_marks.sql": "CREATE TABLE marks (at INTEGER NOT NULL);\n",
        "package.json": `${JSON.stringify({ name: "tally", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
      },
    });
  });
