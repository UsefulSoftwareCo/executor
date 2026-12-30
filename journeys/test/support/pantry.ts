import { Effect, Schema } from "effect";
import type { CliDriver, JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";
import { frameworkVersion } from "../../src/implementation/fixtures.ts";
import { addSource } from "./notebook.ts";

const pantryIndex = `import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const pantry = defineProvider({
  name: "Pantry service",
  auth: {
    token: secrets({
      label: "Pantry token",
      fields: object({ token: string({ description: "The token the pantry accepts" }) }),
    }),
  },
});

const count = query(
  { description: "Count the jars in the pantry", input: object({}) },
  async () => ({ jars: 3 }),
);

export default defineApp(
  { app: { accounts: { workspace: pantry } }, user: { accounts: { service: pantry.many() } } },
  { tools: router({ count }) },
);
`;

export const addPantry = (cli: CliDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name: "Pantry",
      files: {
        "index.ts": pantryIndex,
        "package.json": `${JSON.stringify({ name: "pantry", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
      },
      deploy: true,
    });
  });

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

const Link = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({ value: Schema.Struct({ url: Schema.String }) }),
  }),
});

export const linkForEveryone = (cli: CliDriver, web: Web, app: string) =>
  Effect.gen(function* () {
    const created = yield* cli.run([
      "call",
      "tools.executor.appAccounts.appConnect",
      "--input",
      JSON.stringify({ path: { app, requirement: "workspace" }, body: {} }),
    ]);
    const { execution } = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Link))(
      created.rawStdout,
    ).pipe(Effect.orDie);
    const { url } = execution.value.value;
    yield* web.act("link an account for everyone", async (page) => {
      await page.goto(url);
      await page.getByRole("textbox", { name: /^Token/ }).fill("jar-token");
      await page.getByRole("button", { name: "Connect account" }).click();
      await page.getByRole("heading", { level: 1, name: "Account connected" }).waitFor();
      await page.goto(new URL("/apps", url).toString());
    });
  });
