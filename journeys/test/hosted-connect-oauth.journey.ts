import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  cancelled,
  chooseSavedClient,
  details,
  ended,
} from "../src/journeys/hosted-connect-oauth.ts";
import { openSignedIn } from "./support/hosted.ts";
import { appPath } from "./support/hosted-apps.ts";
import { deployVault } from "./support/hosted-vault.ts";
import {
  approveAtService,
  chooseClient,
  clientAtService,
  denyAtService,
  nameAccount,
  openClientForm,
  readClientChoice,
  registerClient,
  signInAtService,
} from "./support/oauth.ts";
import {
  openClients,
  openConnect,
  registerClient as registerOrganizationClient,
} from "./support/oauth-clients.ts";

for (const declaration of [details.selfHost, details.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=accounts`);
      yield* openClientForm(web);
      const form = yield* web.checkpoint("client-form");
      expect(form).toContain("Client ID");
      const { redirect } = yield* registerClient(web, provider);
      expect(redirect).toBe(`${hosted.url}/api/oauth/callback`);
      yield* signInAtService(web);
      yield* approveAtService(web);
    }),
  );

for (const declaration of [chooseSavedClient.selfHost, chooseSavedClient.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      yield* openClients(web, hosted);
      const everyone = "Everyone in the organization";
      yield* registerOrganizationClient(web, provider, "Iv1.vault-first", everyone);
      const second = yield* registerOrganizationClient(web, provider, "Iv1.vault-second", everyone);
      yield* openConnect(web, hosted, app.id);
      yield* web.checkpoint("choose-client");
      const unchosen = yield* readClientChoice(web);
      expect(unchosen.offered).toContain("Choose an OAuth client");
      expect(unchosen.connectable).toBe(false);
      yield* chooseClient(web, second.id);
      const chosen = yield* readClientChoice(web);
      expect(chosen.offered).toContain(second.id);
      expect(chosen.connectable).toBe(true);
      yield* signInAtService(web);
      expect(yield* clientAtService(web)).toBe(second.id);
      yield* approveAtService(web);
      yield* nameAccount(web, "Vault as chosen");
      const connected = yield* web.checkpoint("connected");
      expect(connected).toContain("Vault as chosen");
    }),
  );

for (const declaration of [cancelled.selfHost, cancelled.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      const accounts = `${appPath(hosted, app.id)}?view=accounts`;
      yield* openSignedIn(web, hosted, accounts);
      yield* openClientForm(web);
      yield* registerClient(web, provider);
      yield* signInAtService(web);
      yield* denyAtService(web, provider);
      const declined = yield* web.checkpoint("declined");
      expect(declined).not.toContain("Name this account");
      yield* web.act("open the app's Accounts tab", async (page) => {
        await page.goto(`${hosted.url}${accounts}`);
        await page.getByRole("button", { name: "Connect new account" }).waitFor();
      });
      const tab = yield* web.checkpoint("no-account");
      expect(tab).not.toContain("Vault as admin");
    }),
  );

for (const declaration of [ended.selfHost, ended.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      const accounts = `${appPath(hosted, app.id)}?view=accounts`;
      yield* openSignedIn(web, hosted, accounts);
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
          .or(page.getByRole("dialog", { name: "Name this account" }))
          .first()
          .waitFor();
      });
      yield* web.checkpoint("ended");
      yield* web.act("open the app's Accounts tab", async (page) => {
        await page.goto(`${hosted.url}${accounts}`);
        await page.getByRole("button", { name: "Connect new account" }).waitFor();
      });
      const tab = yield* web.checkpoint("one-account");
      expect(tab.match(/Vault as admin/gu)?.length ?? 0).toBeGreaterThan(0);
    }),
  );
