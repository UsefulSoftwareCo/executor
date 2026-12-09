import { Effect } from "effect";
import {
  type JourneyStepFailed,
  type LocalInstance,
  seedStandIn,
  type StandIn,
} from "@executor-js/lab";
import type { Page } from "playwright";
import { openAppTab } from "./dashboard.ts";
import { connectVault } from "./oauth.ts";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
  readonly read: <A>(
    step: string,
    action: (page: Page) => Promise<A>,
  ) => Effect.Effect<A, JourneyStepFailed>;
}

export const configuration = "Webhook configuration for Vault as admin (Vault)";

export const openWebhooks = (web: Web, local: LocalInstance) =>
  Effect.gen(function* () {
    yield* web.act("open Apps", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Apps/u })
        .click(),
    );
    yield* openAppTab(web, local, "Vault", "Webhooks");
    yield* web.act("see the webhook configuration", (page) =>
      page.getByRole("textbox", { name: configuration }).waitFor(),
    );
  });

export const vaultWithWebhook = (web: Web, local: LocalInstance, provider: StandIn) =>
  Effect.gen(function* () {
    yield* seedStandIn(provider, { repos: [{ owner: "admin", name: "notes", auto_init: true }] });
    yield* openAppTab(web, local, "Vault", "Accounts");
    const registered = yield* connectVault(web, provider);
    yield* openWebhooks(web, local);
    return registered;
  });

export const saveConfiguration = (
  web: Web,
  text: string,
  until: (page: Page) => Promise<unknown>,
) =>
  web.act(`save the webhook configuration ${text}`, async (page) => {
    await page.getByRole("textbox", { name: configuration }).fill(text);
    await page.getByRole("button", { name: "Save webhook configuration" }).click();
    await until(page);
  });

export const reloadWebhooks = (web: Web, options: { readonly expand: boolean }) =>
  web.act(
    options.expand ? "reload the page and open the webhook configuration" : "reload the page",
    async (page) => {
      await page.reload();
      await page.getByText(configuration).first().waitFor();
      if (options.expand) await page.getByText(configuration).first().click();
      await page.getByRole("textbox", { name: configuration }).waitFor();
    },
  );

export const settledState = (page: Page) =>
  page.getByText("active", { exact: true }).or(page.getByRole("alert")).first().waitFor();
