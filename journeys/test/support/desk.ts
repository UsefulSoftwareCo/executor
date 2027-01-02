import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import type { CliDriver, JourneyStepFailed, LocalInstance } from "@executor-js/lab";
import type { Page } from "playwright";
import { frameworkVersion } from "../../src/implementation/fixtures.ts";
import { addSource } from "./notebook.ts";

const deskIndex = `import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const desk = defineProvider({
  name: "Desk service",
  auth: {
    desk: secrets({
      label: "Desk",
      fields: object({ desk: string({ description: "The desk this account sits at" }) }),
    }),
  },
  health: async () => {},
});

const whoami = query(
  { description: "Say which desk reads and which one writes", input: object({ note: string() }) },
  async (ctx, { note }) => ({
    reads: ctx.user.accounts.reader.fields.desk,
    writes: ctx.user.accounts.writer.fields.desk,
    note,
  }),
);

export default defineApp(
  { user: { accounts: { reader: desk, writer: desk } } },
  { tools: router({ whoami }) },
);
`;

export const addDesk = (cli: CliDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(cli);
    return yield* addSource(cli, {
      name: "Desk",
      files: {
        "index.ts": deskIndex,
        "package.json": `${JSON.stringify({ name: "desk", private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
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
type Use = "reader" | "writer";

export const deskAccount = (page: Page, use: Use) =>
  page.getByRole("region", { name: `Desk service (${use})` });

export const connectDesk = (web: Web, use: Use, name: string) =>
  web.act(`connect ${name} as the ${use}`, async (page) => {
    await deskAccount(page, use).getByRole("button", { name: "Connect new account" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect Desk service" });
    await dialog.getByRole("textbox", { name: /^Desk/ }).fill(name);
    await dialog.getByRole("button", { name: /^(Add|Connect) account$/ }).click();
    const naming = page.getByRole("dialog", { name: "Name this account" });
    await naming.getByRole("textbox", { name: "Account name" }).fill(name);
    await naming.getByRole("button", { name: "Save name" }).click();
    await naming.waitFor({ state: "detached" });
  });

const Accounts = Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String }));

export const accountNamed = (local: LocalInstance, name: string) =>
  Effect.gen(function* () {
    const accounts = yield* HttpClient.execute(
      HttpClientRequest.get(`${local.origin}/v1/accounts?owner=local`).pipe(
        HttpClientRequest.bearerToken(yield* local.apiKey),
      ),
    ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Accounts)));
    return accounts.find(({ label }) => label === name)?.id;
  });

export const linkElsewhere = (
  cli: CliDriver,
  local: LocalInstance,
  link: { readonly app: string; readonly use: Use; readonly name: string },
) =>
  Effect.gen(function* () {
    const account = yield* accountNamed(local, link.name);
    const linked = yield* cli.run([
      "call",
      "tools.executor.appAccounts.userLink",
      "--input",
      JSON.stringify({ path: { app: link.app, requirement: link.use, account } }),
    ]);
    if (linked.exitCode !== 0)
      return yield* Effect.die(new Error(`${link.name} was not linked: ${linked.stderr}`));
  });
