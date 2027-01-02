import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { changedElsewhere, reconnect, unlink } from "../src/journeys/app-accounts.ts";
import { connectAccount } from "./support/accounts.ts";
import { addDesk, connectDesk, deskAccount, linkElsewhere } from "./support/desk.ts";
import { openAccounts, openAppTab } from "./support/dashboard.ts";
import { connectVault, revokeAtService } from "./support/oauth.ts";
import { addBlank } from "./support/notebook.ts";
import { addVault } from "./support/vault.ts";
import { addNotebook } from "./support/notebook.ts";

journey(unlink, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* connectAccount(web, "Kitchen notebook");
    yield* web.act("unlink it from Ledger", async (page) => {
      await page.getByRole("button", { name: "Manage Kitchen notebook" }).click();
      await page.getByRole("menuitem", { name: "Unlink" }).click();
    });
    yield* web.act("see the account kept but unused", (page) =>
      page.getByRole("dialog", { name: "Delete unused account?" }).waitFor(),
    );
    const tree = yield* web.checkpoint("unlinked");
    expect(tree).toContain("Unlinking an account from an app keeps it saved.");
    yield* web.act("keep the account", (page) =>
      page.getByRole("button", { name: "Keep account" }).click(),
    );
    yield* web.act("see Ledger needs an account", (page) =>
      page.getByText("Link an account to use this app.").waitFor(),
    );
    yield* web.act("open Accounts", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Accounts/ })
        .click(),
    );
    yield* web.act("see the account is still saved", (page) =>
      page.getByRole("button", { name: "Manage Kitchen notebook" }).waitFor(),
    );
  }),
);

const checkResult =
  /^(?:Working|Credentials not working|Missing permission|Service unavailable|Check failed)$/u;

journey(reconnect, ({ cli, local, provider, web }) =>
  Effect.gen(function* () {
    yield* addVault(cli, provider);
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Vault", "Accounts");
    const { clientId } = yield* connectVault(web, provider);
    yield* revokeAtService(web, provider, clientId);
    yield* web.act("open Accounts", (page) => page.goto(`${local.origin}/accounts`));
    yield* openAccounts(web);
    yield* web.act("check the account's health", async (page) => {
      await page.getByRole("button", { name: "Manage Vault as admin" }).click();
      await page.getByRole("menuitem", { name: "Check health" }).click();
      const dialog = page.getByRole("dialog", { name: "Account health" });
      await dialog.getByRole("button", { name: "Check now" }).click();
      await dialog.getByText(checkResult).first().waitFor();
      await dialog.getByRole("button", { name: "Close" }).first().click();
      await dialog.waitFor({ state: "detached" });
    });
    yield* web.act("open Apps", (page) => page.goto(`${local.origin}/apps`));
    yield* openAppTab(web, local, "Vault", "Accounts");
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
      await page.waitForURL((url) => url.origin === local.origin);
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.getByText("Checking…").waitFor({ state: "detached" });
    });
    yield* web.act("see the linked account's state again", (page) =>
      page.getByRole("button", { name: "Manage Vault as admin" }).waitFor(),
    );
    const restored = yield* web.checkpoint("restored");
    expect(restored).not.toContain("Credentials not working");
    expect(restored).toContain("Vault as admin Working");
  }),
);

journey(changedElsewhere, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const desk = yield* addDesk(cli);
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Desk", "Accounts");
    yield* connectDesk(web, "reader", "Garden");
    yield* connectDesk(web, "reader", "Kitchen");
    yield* linkElsewhere(cli, local, { app: desk.id, use: "writer", name: "Kitchen" });
    yield* addBlank(cli, "Bell");
    yield* web.act("see the app added after that", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: "Apps 3" })
        .waitFor(),
    );
    yield* web.checkpoint("linked");
    yield* linkElsewhere(cli, local, { app: desk.id, use: "writer", name: "Garden" });
    yield* web.act("see Garden linked to write", (page) =>
      deskAccount(page, "writer").getByRole("button", { name: "Manage Garden" }).waitFor(),
    );
    yield* web.checkpoint("changed");
    yield* web.act("open Desk's tools", (page) =>
      page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: "Tools" })
        .click(),
    );
    yield* web.act("write a note", (page) =>
      page.getByRole("textbox", { name: "Note" }).fill("Water the plants"),
    );
    yield* web.act("ask which desk writes", (page) =>
      page.getByRole("button", { name: "Run tool" }).click(),
    );
    yield* web.act("see Garden write", (page) =>
      page.getByRole("region", { name: "Tool result" }).getByText('"writes": "Garden"').waitFor(),
    );
  }),
);
