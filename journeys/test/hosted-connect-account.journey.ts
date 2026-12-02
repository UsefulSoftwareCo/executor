import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { connect, name, rejected } from "../src/journeys/hosted-connect-account.ts";
import { enterToken } from "./support/accounts.ts";
import { openSignedIn } from "./support/hosted.ts";
import { appPath } from "./support/hosted-apps.ts";
import { addNotebook } from "./support/hosted-notebook.ts";

for (const declaration of [connect.selfHost, connect.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* addNotebook(hosted, { name: "Ledger", deploy: true, accounts: "user" });
      yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=accounts`);
      yield* web.act("open Connect new account", (page) =>
        page.getByRole("button", { name: "Connect new account" }).click(),
      );
      yield* web.act("see the setup guide", (page) =>
        page.getByRole("region", { name: "Setup guide" }).waitFor(),
      );
      const guide = yield* web.checkpoint("guide");
      expect(guide).toContain("Tokens that start with good are accepted.");
      yield* enterToken(web, "good-token");
      yield* web.checkpoint("valid");
      yield* web.act("continue", (page) =>
        page.getByRole("button", { name: "Continue", exact: true }).click(),
      );
      yield* web.act("see the account connected", (page) =>
        page
          .getByRole("dialog", { name: "Name this account" })
          .getByRole("textbox", { name: "Account name" })
          .waitFor(),
      );
      const connected = yield* web.checkpoint("connected");
      expect(connected).toContain("Notebook service is connected.");
      yield* web.act("close", async (page) => {
        await page
          .getByRole("dialog", { name: "Name this account" })
          .getByRole("button", { name: "Close" })
          .click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
      });
      const linked = yield* web.checkpoint("linked");
      expect(linked).not.toContain("Link an account to use this app.");
      yield* web.act("open Tools", async (page) => {
        await page
          .getByRole("navigation", { name: "App navigation" })
          .getByRole("link", { name: "Tools" })
          .click();
        await page.getByRole("navigation", { name: "App tools" }).waitFor();
      });
      yield* web.checkpoint("tools");
    }),
  );

for (const declaration of [rejected.selfHost, rejected.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* addNotebook(hosted, { name: "Ledger", deploy: true, accounts: "user" });
      yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=accounts`);
      yield* web.act("open Connect new account", (page) =>
        page.getByRole("button", { name: "Connect new account" }).click(),
      );
      yield* enterToken(web, "bad-token");
      const tree = yield* web.checkpoint("rejected");
      expect(tree).toContain("Notebook service rejected these credentials");
      expect(tree).toContain('button "Copy fix prompt"');
      yield* web.act("close the form", async (page) => {
        await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
      });
      const unsaved = yield* web.checkpoint("unsaved");
      expect(unsaved).toContain("Link an account to use this app.");
    }),
  );

for (const declaration of [name.selfHost, name.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const app = yield* addNotebook(hosted, { name: "Ledger", deploy: true, accounts: "user" });
      yield* openSignedIn(web, hosted, `${appPath(hosted, app.id)}?view=accounts`);
      yield* web.act("open Connect new account", (page) =>
        page.getByRole("button", { name: "Connect new account" }).click(),
      );
      yield* enterToken(web, "good-token");
      yield* web.act("continue and name the account Kitchen notebook", async (page) => {
        await page.getByRole("button", { name: "Continue", exact: true }).click();
        await page
          .getByRole("dialog", { name: "Name this account" })
          .getByRole("textbox", { name: "Account name" })
          .fill("Kitchen notebook");
      });
      yield* web.checkpoint("naming");
      yield* web.act("save the name", async (page) => {
        await page.getByRole("button", { name: "Save name" }).click();
        await page.getByRole("dialog").waitFor({ state: "detached" });
      });
      const named = yield* web.checkpoint("named");
      expect(named).toContain("Kitchen notebook");
    }),
  );
