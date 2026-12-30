import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { cancelled, chooseSavedClient, ended, signIn } from "../src/journeys/connect-oauth.ts";
import { openAppTab } from "./support/dashboard.ts";
import {
  approveAtService,
  chooseClient,
  clientAtService,
  connectVault,
  denyAtService,
  nameAccount,
  openClientForm,
  readClientChoice,
  registerClient,
  signInAtService,
} from "./support/oauth.ts";
import { openAdvanced } from "./support/oauth-clients.ts";
import { addVault } from "./support/vault.ts";

journey(signIn, ({ cli, local, provider, web }) =>
  Effect.gen(function* () {
    yield* addVault(cli, provider);
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Vault", "Accounts");
    yield* openClientForm(web);
    yield* web.checkpoint("client-form");
    const { redirect } = yield* registerClient(web, provider);
    expect(redirect).toBe(`${local.origin}/api/oauth/callback`);
    yield* signInAtService(web);
    yield* approveAtService(web);
    yield* nameAccount(web, "Vault as admin");
    const connected = yield* web.checkpoint("connected");
    expect(connected).toContain("Vault as admin");
    const whoami = yield* cli.run(["call", "tools.vault.whoami"]);
    expect(whoami.rawStdout).toContain('"login": "admin"');
  }),
);

journey(chooseSavedClient, ({ cli, local, provider, web }) =>
  Effect.gen(function* () {
    yield* addVault(cli, provider);
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Vault", "Accounts");
    const first = yield* connectVault(web, provider);
    yield* web.act("connect another account", async (page) => {
      await page.getByRole("button", { name: "Connect new account" }).click();
      await page.getByRole("dialog", { name: "Connect Vault" }).waitFor();
    });
    yield* openAdvanced(web);
    yield* chooseClient(web, "Enter client details");
    const second = yield* registerClient(web, provider);
    yield* signInAtService(web);
    yield* approveAtService(web);
    yield* nameAccount(web, "Vault as second");
    yield* web.act("connect a third account", async (page) => {
      await page.getByRole("button", { name: "Connect new account" }).click();
      await page
        .getByRole("dialog", { name: "Connect Vault" })
        .getByRole("combobox", { name: "OAuth client" })
        .waitFor();
    });
    yield* web.checkpoint("choose-client");
    const unchosen = yield* readClientChoice(web);
    expect(unchosen.offered).toContain("Choose an OAuth client");
    expect(unchosen.connectable).toBe(false);
    yield* chooseClient(web, second.clientId);
    const chosen = yield* readClientChoice(web);
    expect(chosen.offered).toContain(second.clientId);
    expect(chosen.connectable).toBe(true);
    yield* signInAtService(web);
    const atService = yield* clientAtService(web);
    expect(atService).toBe(second.clientId);
    expect(atService).not.toBe(first.clientId);
    yield* approveAtService(web);
    yield* nameAccount(web, "Vault as chosen");
    const connected = yield* web.checkpoint("connected");
    expect(connected).toContain("Vault as chosen");
  }),
);

journey(ended, ({ cli, local, provider, web }) =>
  Effect.gen(function* () {
    yield* addVault(cli, provider);
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Vault", "Accounts");
    yield* openClientForm(web);
    yield* registerClient(web, provider);
    yield* signInAtService(web);
    const atService = yield* web.read("note the service's sign-in address", async (page) =>
      page.url(),
    );
    yield* approveAtService(web);
    yield* nameAccount(web, "Vault as admin");
    yield* web.act("approve again from the same sign-in page", async (page) => {
      await page.goto(atService);
      await page.getByRole("button", { name: /admin@localhost/u }).click();
      await page
        .getByRole("alert")
        .or(page.getByRole("heading", { level: 1 }))
        .first()
        .waitFor();
    });
    yield* web.checkpoint("ended");
    yield* web.act("return to Accounts", async (page) => {
      await page.getByRole("link", { name: "Return to Accounts" }).click();
      await page.getByRole("heading", { level: 1, name: /^Accounts/u }).waitFor();
    });
    const accounts = yield* web.checkpoint("one-account");
    expect(accounts.match(/strong: Vault as admin/gu)).toHaveLength(1);
  }),
);

journey(cancelled, ({ cli, local, provider, web }) =>
  Effect.gen(function* () {
    yield* addVault(cli, provider);
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Vault", "Accounts");
    yield* openClientForm(web);
    yield* registerClient(web, provider);
    yield* signInAtService(web);
    yield* denyAtService(web, provider);
    const declined = yield* web.checkpoint("declined");
    expect(declined).toContain("Sign-in was cancelled");
    expect(declined).not.toContain("Name this account");
    yield* web.act("return to Accounts", async (page) => {
      await page.getByRole("link", { name: "Return to Accounts" }).click();
      await page.getByRole("heading", { level: 1, name: /^Accounts/u }).waitFor();
    });
    const accounts = yield* web.checkpoint("no-account");
    expect(accounts).not.toContain("Vault");
  }),
);
