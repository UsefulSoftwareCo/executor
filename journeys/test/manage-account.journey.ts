import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { disconnectUnused, health, rename } from "../src/journeys/manage-account.ts";
import { connectAccount } from "./support/accounts.ts";
import { openAccounts, openAppTab } from "./support/dashboard.ts";
import { addNotebook } from "./support/notebook.ts";

journey(rename, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* connectAccount(web, "Kitchen notebook");
    yield* openAccounts(web);
    yield* web.act("edit the account", async (page) => {
      await page.getByRole("button", { name: "Manage Kitchen notebook" }).click();
      await page.getByRole("menuitem", { name: "Edit details" }).click();
    });
    yield* web.act("rename it", async (page) => {
      const dialog = page.getByRole("dialog", { name: "Edit account" });
      await dialog.getByRole("textbox", { name: "Account name" }).fill("Pantry notebook");
      await dialog.getByRole("button", { name: "Save" }).click();
      await dialog.waitFor({ state: "detached" });
    });
    yield* web.act("edit it again", async (page) => {
      await page.getByRole("button", { name: /^Manage .* notebook$/ }).click();
      await page.getByRole("menuitem", { name: "Edit details" }).click();
    });
    yield* web.act("see the new name", (page) =>
      page
        .getByRole("dialog", { name: "Edit account" })
        .getByRole("textbox", { name: "Account name" })
        .waitFor(),
    );
    const tree = yield* web.checkpoint("renamed");
    expect(tree).toContain('textbox "Account name": Pantry notebook');
  }),
);

journey(disconnectUnused, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* connectAccount(web, "Kitchen notebook");
    yield* web.act("unlink it from Ledger", async (page) => {
      await page.getByRole("button", { name: "Manage Kitchen notebook" }).click();
      await page.getByRole("menuitem", { name: "Unlink" }).click();
    });
    yield* web.act("keep the account", (page) =>
      page
        .getByRole("dialog", { name: "Delete unused account?" })
        .getByRole("button", { name: "Keep account" })
        .click(),
    );
    yield* web.act("see Ledger needs an account", (page) =>
      page.getByText("Link an account to use this app.").waitFor(),
    );
    yield* openAccounts(web);
    yield* web.act("choose Disconnect account", async (page) => {
      await page.getByRole("button", { name: "Manage Kitchen notebook" }).click();
      await page.getByRole("menuitem", { name: "Disconnect account" }).click();
    });
    yield* web.act("see the warning", (page) =>
      page.getByRole("dialog", { name: "Disconnect account?" }).waitFor(),
    );
    const unused = yield* web.checkpoint("unused");
    expect(unused).toContain("No apps use this account");
  }),
);

journey(health, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* connectAccount(web, "Kitchen notebook");
    yield* openAccounts(web);
    yield* web.act("check its health", async (page) => {
      await page.getByRole("button", { name: "Manage Kitchen notebook" }).click();
      await page.getByRole("menuitem", { name: "Check health" }).click();
    });
    yield* web.act("see the result", (page) =>
      page.getByRole("dialog", { name: "Account health" }).getByRole("listitem").waitFor(),
    );
    const tree = yield* web.checkpoint("checked");
    expect(tree).toContain("Ledger Working");
  }),
);
