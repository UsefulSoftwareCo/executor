import { Effect } from "effect";
import { seedStandIn, type JourneyStepFailed, type StandIn } from "@executor-js/lab";
import type { Page } from "playwright";
import type { HostedVisitor } from "../../src/implementation/harness.ts";
import { copied } from "./clipboard.ts";
import { openSignedIn } from "./hosted.ts";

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

export type MintedClient = { readonly id: string; readonly secret: string };

const clientsDialog = (page: Page) => page.getByRole("dialog", { name: "OAuth clients" });
const connectDialog = (page: Page) => page.getByRole("dialog", { name: "Connect Vault" });

export const openClients = (web: Web, person: HostedVisitor) =>
  Effect.gen(function* () {
    yield* openSignedIn(
      web,
      person,
      `/org/${person.organization?.slug ?? ""}/accounts?manage=oauth-clients`,
    );
    yield* web.act("see the OAuth clients", (page) =>
      clientsDialog(page)
        .getByText("No OAuth clients yet.")
        .or(clientsDialog(page).getByRole("list", { name: "OAuth clients" }))
        .first()
        .waitFor(),
    );
  });

export const seedClient = (web: Web, provider: StandIn, id: string) =>
  Effect.gen(function* () {
    const redirect = yield* web.read(...copied("Copy redirect URL"));
    const client: MintedClient = { id, secret: `${id}-secret` };
    const registered = {
      client_id: client.id,
      client_secret: client.secret,
      name: "Executor",
      redirect_uris: [redirect],
    };
    yield* seedStandIn(
      provider,
      provider.service === "okta" ? { oauth_clients: [registered] } : { oauth_apps: [registered] },
    ).pipe(Effect.orDie);
    return client;
  });

const fillClient = (web: Web, form: string, client: MintedClient) =>
  web.act(`enter the client's details in ${form}`, async (page) => {
    const fields = clientsDialog(page).getByRole("form", { name: form });
    await fields.getByLabel("Client ID").fill(client.id);
    await fields.getByLabel("Client secret (optional)").fill(client.secret);
  });

const chooseAudience = (web: Web, form: string, audience: string) =>
  web.act(`make the client for ${audience}`, async (page) => {
    await clientsDialog(page)
      .getByRole("form", { name: form })
      .getByRole("combobox", { name: "Who can use this client" })
      .click();
    await page.getByRole("option", { name: audience }).click();
  });

export const registerClient = (
  web: Web,
  provider: StandIn,
  id: string,
  audience: string,
  service = /^Vault/u,
) =>
  Effect.gen(function* () {
    const form = "Register OAuth client";
    yield* web.act("open the registration form", async (page) => {
      await clientsDialog(page).getByRole("button", { name: "Register client" }).click();
      await clientsDialog(page).getByRole("form", { name: form }).waitFor();
    });
    yield* web.act("choose the app's service", async (page) => {
      const offered = clientsDialog(page).getByRole("combobox", { name: "Service" });
      if ((await offered.innerText()).includes("Choose a service")) {
        await offered.click();
        await page.getByRole("option", { name: service }).click();
      }
    });
    const client = yield* seedClient(web, provider, id);
    yield* fillClient(web, form, client);
    yield* chooseAudience(web, form, audience);
    yield* web.act("register the client", async (page) => {
      const fields = clientsDialog(page).getByRole("form", { name: form });
      await fields.getByRole("button", { name: "Register" }).click();
      await fields.waitFor({ state: "detached" });
      await clientsDialog(page).getByRole("list", { name: "OAuth clients" }).waitFor();
    });
    return client;
  });

export const editClient = (
  web: Web,
  change: {
    readonly seed?: { readonly provider: StandIn; readonly id: string };
    readonly audience?: string;
  },
) =>
  Effect.gen(function* () {
    const form = "Edit OAuth client";
    yield* web.act("edit the client", async (page) => {
      await clientsDialog(page)
        .getByRole("button", { name: /^Manage Vault client/u })
        .click();
      await page.getByRole("menuitem", { name: "Edit" }).click();
      await clientsDialog(page).getByRole("form", { name: form }).waitFor();
    });
    const replacement =
      change.seed === undefined
        ? undefined
        : yield* seedClient(web, change.seed.provider, change.seed.id);
    if (replacement !== undefined) yield* fillClient(web, form, replacement);
    if (change.audience !== undefined) yield* chooseAudience(web, form, change.audience);
    yield* web.act("save the client", async (page) => {
      const fields = clientsDialog(page).getByRole("form", { name: form });
      await fields.getByRole("button", { name: "Save" }).click();
      await fields.waitFor({ state: "detached" });
    });
    return replacement;
  });

export const listedClients = (web: Web) =>
  web.read("read the listed clients", (page) =>
    clientsDialog(page).getByRole("list", { name: "OAuth clients" }).innerText(),
  );

export const openConnect = (web: Web, person: HostedVisitor, app: string) =>
  Effect.gen(function* () {
    yield* openSignedIn(
      web,
      person,
      `/org/${person.organization?.slug ?? ""}/apps/${app}?view=accounts`,
    );
    yield* web.act("connect a new account", async (page) => {
      await page.getByRole("button", { name: "Connect new account" }).click();
      await connectDialog(page)
        .getByRole("group", { name: "Connection options" })
        .or(connectDialog(page).getByLabel("Client ID"))
        .first()
        .waitFor();
    });
  });

export const openAdvanced = (web: Web) =>
  web.act("open Advanced", async (page) => {
    await connectDialog(page)
      .locator("details")
      .filter({ hasText: "Advanced" })
      .locator("summary")
      .click();
    await connectDialog(page).locator("details[open]").filter({ hasText: "Advanced" }).waitFor();
  });

export const offeredClient = (web: Web) =>
  web.read("read the client offered", (page) =>
    connectDialog(page).getByRole("combobox", { name: "OAuth client" }).innerText(),
  );

export const signInWithOfferedClient = (web: Web) =>
  web.act("sign in at the service with the offered client", async (page) => {
    await connectDialog(page).getByRole("button", { name: "Connect Vault" }).click();
    await page.getByRole("button", { name: /admin@localhost/u }).waitFor();
  });
