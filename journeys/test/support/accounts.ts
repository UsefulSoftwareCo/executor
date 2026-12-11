import { Effect, Schema } from "effect";
import type { CliDriver, JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const enterToken = (web: Web, token: string) =>
  web.act(`enter the token ${token} and submit it`, async (page) => {
    const dialog = page.getByRole("dialog", { name: "Connect Notebook service" });
    await dialog.getByRole("textbox", { name: /^Token/ }).fill(token);
    await dialog.getByRole("button", { name: /^(Add|Connect) account$/ }).click();
    await dialog.getByRole("button", { name: "Validating…" }).waitFor({ state: "detached" });
  });

export const connectAccount = (web: Web, name: string) =>
  web.act(`connect a working account named ${name}`, async (page) => {
    await page.getByRole("button", { name: "Connect new account" }).click();
    const dialog = page.getByRole("dialog", { name: "Connect Notebook service" });
    await dialog.getByRole("textbox", { name: /^Token/ }).fill("good-token");
    await dialog.getByRole("button", { name: /^(Add|Connect) account$/ }).click();
    const naming = page.getByRole("dialog", { name: "Name this account" });
    await naming.getByRole("textbox", { name: "Account name" }).fill(name);
    await naming.getByRole("button", { name: "Save name" }).click();
    await naming.waitFor({ state: "detached" });
  });

export const openConnectForm = async (page: Page, provider: string) => {
  await page
    .getByRole("region", { name: provider })
    .getByRole("button", { name: "Connect new account" })
    .click();
  return page.getByRole("dialog", { name: `Connect ${provider}` });
};

export const connectIdentity = (web: Web) =>
  web.act("connect Identity", async (page) => {
    const dialog = await openConnectForm(page, "Identity");
    await dialog.getByLabel("Client ID").fill("identity-client");
    await dialog.getByLabel("Client secret").fill("identity-secret");
    await dialog.getByRole("button", { name: "Connect Identity" }).click();
    await page.getByRole("dialog", { name: "Name this account" }).waitFor();
  });

export const chooseSubjectAccount = async (page: Page, account: RegExp) => {
  const dialog = page.getByRole("dialog", { name: "Connect Downstream" });
  await dialog.getByRole("combobox", { name: "Subject account" }).click();
  await page.getByRole("option", { name: account }).click();
  return dialog;
};

const Link = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({ value: Schema.Struct({ url: Schema.String }) }),
  }),
});

export const connectionLink = (cli: CliDriver, app: string) =>
  cli
    .run([
      "call",
      "tools.executor.appAccounts.userConnect",
      "--input",
      JSON.stringify({ path: { app, requirement: "notebook" }, body: {} }),
    ])
    .pipe(
      Effect.flatMap((result) =>
        Schema.decodeUnknownEffect(Schema.fromJsonString(Link))(result.rawStdout),
      ),
      Effect.map((decoded) => decoded.execution.value.value.url),
      Effect.orDie,
    );
