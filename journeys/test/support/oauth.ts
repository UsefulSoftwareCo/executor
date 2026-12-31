import { Effect } from "effect";
import { mintOAuthClient, type JourneyStepFailed, type StandIn } from "@executor-js/lab";
import type { Page } from "playwright";
import { copied } from "./clipboard.ts";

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

export const openClientForm = (web: Web) =>
  web.act("connect a new account", async (page) => {
    await page.getByRole("button", { name: "Connect new account" }).click();
    await page.getByRole("dialog", { name: "Connect Vault" }).getByLabel("Client ID").waitFor();
  });

export const registerClient = (web: Web, provider: StandIn) =>
  Effect.gen(function* () {
    const redirect = yield* web.read(...copied("Copy redirect URL"));
    const client = yield* mintOAuthClient(provider, redirect).pipe(Effect.orDie);
    yield* web.act("enter the OAuth client's details", async (page) => {
      const dialog = page.getByRole("dialog", { name: "Connect Vault" });
      await dialog.getByLabel("Client ID").fill(client.client_id ?? "");
      await dialog.getByLabel("Client secret").fill(client.client_secret ?? "");
    });
    return { redirect, clientId: client.client_id ?? "" };
  });

export const revokeAtService = (web: Web, provider: StandIn, clientId: string) =>
  web.act("revoke Executor's access in the service's settings", async (page) => {
    await page.goto(`${provider.url}/settings/connections/applications/${clientId}`);
    await page.getByRole("button", { name: "Revoke access" }).click();
    await page.waitForURL((url) => url.pathname === "/settings/applications");
  });

export const connectVault = (web: Web, provider: StandIn) =>
  Effect.gen(function* () {
    yield* openClientForm(web);
    const registered = yield* registerClient(web, provider);
    yield* signInAtService(web);
    yield* approveAtService(web);
    yield* nameAccount(web, "Vault as admin");
    return registered;
  });

export const signInAtService = (web: Web) =>
  web.act("sign in at the service", async (page) => {
    await page.getByRole("dialog").getByRole("button", { name: "Connect Vault" }).click();
    await page.getByRole("button", { name: /admin@localhost/u }).waitFor();
  });

export const approveAtService = (web: Web) =>
  web.act("approve there as admin", async (page) => {
    await page.getByRole("button", { name: /admin@localhost/u }).click();
    await page.getByRole("dialog", { name: "Name this account" }).waitFor();
  });

export const denyAtService = (web: Web, provider: StandIn) =>
  web.act("decline there", async (page) => {
    await page.getByRole("link", { name: "Deny" }).click();
    await page.waitForURL((url) => url.origin !== new URL(provider.url).origin);
    await page.getByRole("alert").or(page.getByRole("dialog")).first().waitFor();
  });

export const nameAccount = (web: Web, name: string) =>
  web.act(`name the account ${name}`, async (page) => {
    const naming = page.getByRole("dialog", { name: "Name this account" });
    await naming.getByRole("textbox", { name: "Account name" }).fill(name);
    await naming.getByRole("button", { name: "Save name" }).click();
    await naming.waitFor({ state: "detached" });
    await page.getByText("Checking…").waitFor({ state: "detached" });
  });

const connectForm = (page: Page) => page.getByRole("dialog", { name: "Connect Vault" });

export const readClientChoice = (web: Web) =>
  web.read("read the OAuth client choice", async (page) => ({
    offered: await connectForm(page).getByRole("combobox", { name: "OAuth client" }).innerText(),
    connectable: await connectForm(page).getByRole("button", { name: "Connect Vault" }).isEnabled(),
  }));

export const chooseClient = (web: Web, clientId: string) =>
  web.act(`choose the OAuth client ${clientId}`, async (page) => {
    await connectForm(page).getByRole("combobox", { name: "OAuth client" }).click();
    await page.getByRole("option", { name: clientId }).click();
    await connectForm(page).getByRole("button", { name: "Connect Vault" }).waitFor();
  });

export const clientAtService = (web: Web) =>
  web.read("read the client the service's sign-in is for", async (page) =>
    new URL(page.url()).searchParams.get("client_id"),
  );
