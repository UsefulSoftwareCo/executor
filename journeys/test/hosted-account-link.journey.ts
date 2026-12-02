import { expect } from "@effect/vitest";
import { Effect, Exit } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { fromLink, otherUser } from "../src/journeys/hosted-account-links.ts";
import {
  accountLink,
  becomeAtService,
  callTool,
  linkedAccounts,
} from "./support/hosted-account-links.ts";
import { chooseAccess, openAppTab, openSignedIn, saveAccess } from "./support/hosted.ts";
import { enterToken } from "./support/accounts.ts";
import { appPath } from "./support/hosted-apps.ts";
import { addNotebook } from "./support/hosted-notebook.ts";
import { deployVault } from "./support/hosted-vault.ts";
import { openClientForm, registerClient, signInAtService } from "./support/oauth.ts";

for (const declaration of [fromLink.selfHost, fromLink.cloud])
  journey(declaration, ({ hosted, web }) =>
    Effect.gen(function* () {
      const app = yield* addNotebook(hosted, { name: "Notebook", deploy: true, accounts: "user" });
      const before = yield* Effect.exit(callTool(hosted, app.id, "shout", { word: "hello" }));
      expect(Exit.isFailure(before)).toBe(true);
      const link = new URL(yield* accountLink(hosted, app.id, "notebook"));
      yield* openSignedIn(web, hosted, `${link.pathname}${link.search}`);
      yield* web.act("see the account form", (page) =>
        page
          .getByRole("dialog", { name: "Connect Notebook service" })
          .getByRole("region", { name: "Setup guide" })
          .waitFor(),
      );
      const form = yield* web.checkpoint("form");
      expect(form).toContain("Tokens that start with good are accepted.");
      yield* enterToken(web, "good-token");
      yield* web.act("continue and see the account connected", async (page) => {
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page
          .getByRole("dialog", { name: "Name this account" })
          .getByRole("textbox", { name: "Account name" })
          .waitFor();
      });
      const connected = yield* web.checkpoint("connected");
      expect(connected).toContain("Notebook service is connected.");
      const after = yield* Effect.exit(callTool(hosted, app.id, "shout", { word: "hello" }));
      expect(Exit.isSuccess(after) ? JSON.stringify(after.value) : "refused").toContain("HELLO");
    }),
  );

for (const declaration of [otherUser.selfHost, otherUser.cloud])
  journey(declaration, ({ hosted, provider, web }) =>
    Effect.gen(function* () {
      const app = yield* deployVault(hosted, provider);
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* openAppTab(web, hosted, { id: app.id, name: "Vault" }, "Settings");
      yield* chooseAccess(web, "Everyone in the organization");
      yield* saveAccess(web);
      yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=accounts`);
      yield* openClientForm(web);
      yield* registerClient(web, provider);
      yield* signInAtService(web);
      yield* becomeAtService(web, member);
      yield* web.act("approve there and come back to Executor", async (page) => {
        await page.getByRole("button", { name: /admin@localhost/u }).click();
        await page.waitForURL((url) => url.origin === new URL(hosted.url).origin);
        await page.getByRole("alert").first().waitFor();
      });
      const refused = yield* web.checkpoint("refused");
      expect(refused).toContain("Another Executor user started this sign-in.");
      expect(yield* linkedAccounts(hosted, app.id)).toEqual([]);
      yield* openSignedIn(web, member, `${appPath(hosted, app.id)}?view=accounts`);
      yield* web.act("see the member's Vault accounts", (page) =>
        page.getByRole("region", { name: "Your accounts" }).waitFor(),
      );
      const none = yield* web.checkpoint("member-none");
      expect(none).not.toContain("Vault as admin");
      expect(none).not.toContain('radio "');
    }),
  );
