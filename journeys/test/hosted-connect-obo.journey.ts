import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { appAccount, member, rejected } from "../src/journeys/hosted-connect-obo.ts";
import { openAppTab } from "./support/hosted.ts";
import {
  chooseSubjectAccount,
  deployBridge,
  enterAnotherClient,
  enterMintedClient,
  openConnect,
  signInAtOkta,
  tokenExchanges,
} from "./support/hosted-bridge.ts";
import { shareApp } from "./support/hosted-notebook.ts";
import { nameAccount } from "./support/oauth.ts";
import { openClients, registerClient } from "./support/oauth-clients.ts";

for (const declaration of [member.selfHost, member.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployBridge(hosted, provider, {
        name: "Bridge",
        requirements: "each-person",
      });
      yield* shareApp(hosted, app.id, { kind: "everyone" });
      const joined = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openClients(web, hosted);
      yield* registerClient(web, provider, "bridge-team", "Everyone in the organization", /Okta/u);

      yield* openAppTab(web, joined, app, "Accounts");
      yield* openConnect(web, "Okta");
      yield* signInAtOkta(web);
      yield* nameAccount(web, "Okta as member");

      yield* openConnect(web, "Partner");
      const subjectOnly = yield* web.checkpoint("subject-only");
      expect(subjectOnly).toContain('combobox "Subject account"');
      expect(subjectOnly).not.toContain("Client ID");
      expect(subjectOnly).not.toContain("Client secret");

      yield* chooseSubjectAccount(web, /Okta as member/u);
      yield* web.act("connect Partner on behalf of Okta as member", async (page) => {
        await page
          .getByRole("dialog", { name: "Connect Partner" })
          .getByRole("button", { name: "Connect Partner" })
          .click();
        await page.getByRole("dialog", { name: "Name this account" }).waitFor();
      });
      yield* nameAccount(web, "Partner for member");
      const connected = yield* web.checkpoint("connected");
      expect(connected).toContain("Okta as member");
      expect(connected).toContain("Partner for member");
      expect(yield* tokenExchanges(provider)).toEqual([200]);

      yield* openAppTab(web, joined, app, "Tools");
      yield* web.act("run the tool", (page) =>
        page.getByRole("button", { name: "Run tool" }).click(),
      );
      yield* web.act("see the tool's answer", (page) =>
        page.getByRole("region", { name: "Tool result" }).or(page.getByRole("alert")).waitFor(),
      );
      const toolRan = yield* web.checkpoint("tool-ran");
      expect(toolRan).toContain('\\"linked\\": true');
    }),
  );

for (const declaration of [rejected.selfHost, rejected.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployBridge(hosted, provider, {
        name: "Bridge",
        requirements: "each-person",
      });
      yield* openAppTab(web, hosted, app, "Accounts");
      yield* openConnect(web, "Okta");
      yield* enterMintedClient(web, provider, "Okta");
      yield* signInAtOkta(web);
      yield* nameAccount(web, "Okta primary");

      yield* openConnect(web, "Partner");
      yield* enterAnotherClient(web);
      yield* enterMintedClient(web, provider, "Partner");
      yield* chooseSubjectAccount(web, /Okta primary/u);
      yield* web.act(
        "exchange Okta primary's token as a client it was not issued to",
        async (page) => {
          const form = page.getByRole("dialog", { name: "Connect Partner" });
          await form.getByRole("button", { name: "Connect Partner" }).click();
          await form.getByRole("alert").waitFor();
        },
      );
      const refused = yield* web.checkpoint("refused");
      expect(refused).toContain('alert "Subject token rejected by service"');
      expect(refused).toContain(
        "invalid_grant: Subject token was not issued to the authenticated client.",
      );
      expect(yield* tokenExchanges(provider)).toEqual([400]);

      yield* web.act("close the refused form", async (page) => {
        const form = page.getByRole("dialog", { name: "Connect Partner" });
        await form.getByRole("button", { name: "Close" }).click();
        await form.waitFor({ state: "detached" });
      });
      const noAccount = yield* web.checkpoint("no-account");
      expect(noAccount).toContain("Okta primary");
      expect(noAccount).not.toContain("Partner accounts");
    }),
  );

for (const declaration of [appAccount.selfHost, appAccount.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployBridge(hosted, provider, {
        name: "Shared",
        requirements: "everyone",
      });
      yield* openAppTab(web, hosted, app, "Accounts");
      yield* web.act("open the form that connects Partner for everyone", async (page) => {
        await page
          .getByRole("region", { name: "App accounts" })
          .getByRole("button", { name: "Connect new account" })
          .click();
        await page
          .getByRole("dialog", { name: "Connect Partner" })
          .getByRole("heading", { name: "Connect Partner" })
          .waitFor();
      });
      const explained = yield* web.checkpoint("explained");
      expect(explained).toContain("works only for accounts each person links for themselves");
      expect(explained).not.toContain("Client ID");
      expect(explained).not.toContain('button "Connect Partner"');

      yield* web.act("close the dialog", async (page) => {
        const form = page.getByRole("dialog", { name: "Connect Partner" });
        await form.getByRole("button", { name: "Close" }).click();
        await form.waitFor({ state: "detached" });
      });
      const noneAdded = yield* web.checkpoint("none-added");
      expect(noneAdded).not.toContain("Partner accounts");
      expect(yield* tokenExchanges(provider)).toEqual([]);
    }),
  );
