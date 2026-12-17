import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { credentials, editors } from "../src/journeys/hosted-app-accounts.ts";
import { reconnect } from "../src/journeys/hosted-app-accounts-reconnect.ts";
import { appsPath, openAppTab, openSignedIn } from "./support/hosted.ts";
import { openAccounts } from "./support/dashboard.ts";
import { deployVault } from "./support/hosted-vault.ts";
import { connectVault, revokeAtService } from "./support/oauth.ts";
import { appPath } from "./support/hosted-apps.ts";
import { addNotebook, shareApp } from "./support/hosted-notebook.ts";
import {
  connectDeployment,
  credentialsForm,
  deploymentsIndex,
  deploymentUrl,
  openUpdateCredentials,
} from "./support/deployments.ts";

for (const declaration of [editors.selfHost, editors.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* addNotebook(hosted, { name: "Ledger", deploy: true, accounts: "app" });
      yield* shareApp(hosted, app.id, { kind: "everyone" });
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openSignedIn(web, member, `${appPath(hosted, app.id)}?view=accounts`);
      yield* web.act("see App accounts", (page) =>
        page.getByRole("region", { name: "App accounts" }).waitFor(),
      );
      const refused = yield* web.checkpoint("refused");
      expect(refused).not.toContain('button "Connect new account"');
    }),
  );

journey(reconnect, ({ web, hosted, provider }) =>
  Effect.gen(function* () {
    const deployed = yield* deployVault(hosted, provider);
    const vault = { id: deployed.id, name: "Vault" };
    yield* openSignedIn(web, hosted, `${appPath(hosted, vault.id)}?view=accounts`);
    const { clientId } = yield* connectVault(web, provider);
    yield* revokeAtService(web, provider, clientId);
    yield* openSignedIn(web, hosted, appsPath(hosted));
    yield* openAccounts(web);
    yield* web.act("check the account's health", async (page) => {
      await page.getByRole("button", { name: "Manage Vault as admin" }).click();
      await page.getByRole("menuitem", { name: "Check health" }).click();
      const dialog = page.getByRole("dialog", { name: "Account health" });
      await dialog.getByRole("button", { name: "Check now" }).click();
      await dialog
        .getByText(
          /^(?:Working|Credentials not working|Missing permission|Service unavailable|Check failed)$/u,
        )
        .first()
        .waitFor();
      await dialog.getByRole("button", { name: "Close" }).first().click();
      await dialog.waitFor({ state: "detached" });
    });
    yield* openAppTab(web, hosted, vault, "Tools");
    yield* web.act("see what Tools offers", (page) =>
      page
        .getByText("to load tools.")
        .or(page.getByRole("button", { name: "whoami", exact: true }))
        .first()
        .waitFor(),
    );
    yield* openAppTab(web, hosted, vault, "Accounts");
    yield* web.act("see the linked account's state", (page) =>
      page.getByRole("button", { name: "Manage Vault as admin" }).waitFor(),
    );
    const refused = yield* web.checkpoint("refused");
    expect(refused).toContain("Credentials not working");
    yield* web.act("reconnect Vault from the account's menu", async (page) => {
      await page.getByRole("button", { name: "Manage Vault as admin" }).click();
      await page.getByRole("menuitem", { name: "Reconnect" }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: /^Reconnect/u })
        .click();
      await page.getByRole("button", { name: /admin@localhost/u }).waitFor();
    });
    yield* web.act("approve there as admin", async (page) => {
      await page.getByRole("button", { name: /admin@localhost/u }).click();
      await page.waitForURL((url) => url.origin === new URL(hosted.url).origin);
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.getByText("Checking…").waitFor({ state: "detached" });
    });
    yield* web.act("see the linked account's state", (page) =>
      page.getByRole("button", { name: "Manage Vault as admin" }).waitFor(),
    );
    const restored = yield* web.checkpoint("restored");
    expect(restored).not.toContain("Credentials not working");
    expect(restored).toContain("Vault as admin Working");
    yield* openAppTab(web, hosted, vault, "Tools");
    yield* web.act("see Vault's tools again", (page) =>
      page.getByRole("button", { name: "whoami", exact: true }).waitFor(),
    );
  }),
);

for (const declaration of [credentials.selfHost, credentials.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* addNotebook(hosted, {
        name: "Deployments",
        deploy: true,
        accounts: "user",
        index: deploymentsIndex,
      });
      yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=accounts`);
      yield* connectDeployment(web);
      yield* openUpdateCredentials(web, "Reconnect Deployment service");
      yield* web.checkpoint("prefilled");
      expect(yield* credentialsForm(web, "Reconnect Deployment service")).toEqual({
        url: deploymentUrl,
        key: "",
      });
    }),
  );
