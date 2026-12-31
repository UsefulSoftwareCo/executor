import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  choose,
  marked,
  notRead,
  pairFirst,
  service,
  setUpFirst,
} from "../src/journeys/one-password.ts";
import { openAppTab } from "./support/dashboard.ts";
import { addNotebook } from "./support/notebook.ts";

journey(choose, ({ local, cli, web, onePassword }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.personLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* web.act("open Connect new account", (page) =>
      page.getByRole("button", { name: "Connect new account" }).click(),
    );
    yield* web.act("see Use 1Password", (page) =>
      page.getByRole("button", { name: "Use 1Password" }).waitFor(),
    );
    yield* web.checkpoint("offered");
    expect(yield* onePassword.commands).toEqual([]);
    yield* web.act("choose Use 1Password", (page) =>
      page.getByRole("button", { name: "Use 1Password" }).click(),
    );
    yield* web.act("see the items", (page) =>
      page.getByRole("button", { name: /^Bank/ }).waitFor(),
    );
    yield* web.checkpoint("items");
    yield* web.act("search and choose the item", async (page) => {
      await page.getByRole("textbox", { name: "Search 1Password for Token" }).fill("notebook");
      await page.getByRole("button", { name: "Notebook service Work" }).click();
    });
    yield* web.act("choose the field", async (page) => {
      await page.getByRole("combobox", { name: "Field" }).click();
      await page.getByRole("option", { name: "token" }).click();
    });
    yield* web.checkpoint("chosen");
    yield* web.act("add the account", (page) =>
      page
        .getByRole("dialog", { name: "Connect Notebook service" })
        .getByRole("button", { name: "Add account" })
        .click(),
    );
    yield* web.act("close the naming dialog", (page) =>
      page
        .getByRole("dialog", { name: "Name this account" })
        .getByRole("button", { name: "Close" })
        .click(),
    );
    yield* web.act("open Tools", (page) =>
      page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: "Tools" })
        .click(),
    );
    yield* web.act("see the tools", (page) =>
      page.getByRole("heading", { level: 2, name: "Double", exact: true }).waitFor(),
    );
    const tree = yield* web.checkpoint("connected");
    expect(tree).not.toContain("good-token");
  }),
);

journey(service, ({ local, cli, web, onePassword }) =>
  Effect.gen(function* () {
    yield* onePassword.change((state) => ({ ...state, app: "locked", accounts: [] }));
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.personLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* web.act("open Use 1Password", async (page) => {
      await page.getByRole("button", { name: "Connect new account" }).click();
      await page.getByRole("button", { name: "Use 1Password" }).click();
      await page.getByRole("button", { name: "Add a service account" }).click();
    });
    const enter = (token: string) =>
      web.act(`enter the token ${token}`, async (page) => {
        await page.getByRole("textbox", { name: "Service account name" }).fill("Servers");
        await page.getByRole("textbox", { name: "Service account token" }).fill(token);
        await page.getByRole("button", { name: "Add service account" }).click();
      });
    yield* enter("ops_not-a-token");
    yield* web.act("see that it is refused", (page) =>
      page.getByText("1Password does not accept").first().waitFor(),
    );
    yield* web.checkpoint("refused");
    yield* enter("ops_stand-in-token");
    yield* web.act("see its items", (page) =>
      page.getByRole("button", { name: "Deploy key Servers" }).waitFor(),
    );
    const tree = yield* web.checkpoint("added");
    expect(tree).not.toContain("ops_");
    yield* web.act("choose the item and add the account", async (page) => {
      await page.getByRole("button", { name: "Deploy key Servers" }).click();
      await page.getByRole("button", { name: "Add account", disabled: false }).click();
      await page.getByRole("dialog", { name: "Name this account" }).waitFor();
    });
    expect(yield* onePassword.questions).toBe(0);
  }),
);

journey(pairFirst, ({ local, cli, web, onePassword }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* web.act("open Use 1Password", async (page) => {
      await page.getByRole("button", { name: "Connect new account" }).click();
      await page.getByRole("button", { name: "Use 1Password" }).click();
      await page.getByText("To choose from 1Password").waitFor();
    });
    yield* web.checkpoint("told");
    yield* web.act("paste the token instead", async (page) => {
      await page.getByRole("button", { name: "Paste it instead" }).click();
      await page.getByRole("textbox", { name: /^Token/ }).waitFor();
    });
    expect(yield* onePassword.commands).toEqual([]);
  }),
);

journey(setUpFirst, ({ local, cli, web, onePassword }) =>
  Effect.gen(function* () {
    yield* onePassword.uninstall;
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.personLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* web.act("open Use 1Password", async (page) => {
      await page.getByRole("button", { name: "Connect new account" }).click();
      await page.getByRole("button", { name: "Use 1Password" }).click();
      await page.getByRole("link", { name: "Install it" }).waitFor();
    });
    yield* web.checkpoint("told");
    yield* onePassword.install;
    yield* web.act("check again", (page) =>
      page.getByRole("button", { name: "Check again" }).click(),
    );
    yield* web.act("see the items", (page) =>
      page.getByRole("button", { name: "Notebook service Work" }).waitFor(),
    );
    yield* web.checkpoint("ready");
  }),
);

journey(marked, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.personLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    const named = (name: string) =>
      web.act(`add the account and name it ${name}`, async (page) => {
        await page.getByRole("button", { name: "Add account" }).click();
        const naming = page.getByRole("dialog", { name: "Name this account" });
        await naming.getByRole("textbox", { name: "Account name" }).fill(name);
        await naming.getByRole("button", { name: "Save name" }).click();
        await naming.waitFor({ state: "detached" });
      });
    yield* web.act("paste a token", async (page) => {
      await page.getByRole("button", { name: "Connect new account" }).click();
      await page.getByRole("textbox", { name: /^Token/ }).fill("good-pasted");
    });
    yield* named("Pasted");
    yield* web.act("choose a token from 1Password", async (page) => {
      await page.getByRole("button", { name: "Connect new account" }).click();
      await page.getByRole("button", { name: "Use 1Password" }).click();
      await page.getByRole("button", { name: "Notebook service Work" }).click();
      await page.getByRole("combobox", { name: "Field" }).filter({ hasText: "token" }).waitFor();
    });
    yield* named("Shared");
    yield* web.act("see the mark in the app", (page) =>
      page.getByRole("listitem").filter({ hasText: "Shared" }).getByText("1Password").waitFor(),
    );
    const inTheApp = yield* web.checkpoint("in-the-app");
    expect(inTheApp.split("1Password").length - 1).toBe(1);
    yield* web.act("open Update credentials", async (page) => {
      await page.getByRole("button", { name: "Manage Shared" }).click();
      await page.getByRole("menuitem", { name: "Update credentials" }).click();
      await page.getByText("This account's key comes from 1Password").waitFor();
    });
    yield* web.checkpoint("in-update");
    yield* web.act("open all accounts", async (page) => {
      await page.keyboard.press("Escape");
      await page.getByRole("link", { name: /^Accounts \d/u }).click();
      await page.getByRole("heading", { level: 1, name: "Accounts" }).waitFor();
      await page.getByRole("textbox", { name: "Search accounts…" }).fill("Shared");
      await page.getByRole("button", { name: "Manage Pasted" }).waitFor({ state: "detached" });
      await page.getByText("1Password", { exact: true }).waitFor();
    });
    const inAccounts = yield* web.checkpoint("in-accounts");
    expect(inAccounts.split("1Password").length - 1).toBe(1);
    expect(inAccounts).not.toContain("op://");
  }),
);

journey(notRead, ({ local, cli, web, onePassword }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.personLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* web.act("add an account from 1Password", async (page) => {
      await page.getByRole("button", { name: "Connect new account" }).click();
      await page.getByRole("button", { name: "Use 1Password" }).click();
      await page.getByRole("button", { name: "Notebook service Work" }).click();
      await page.getByRole("button", { name: "Add account", disabled: false }).click();
      const naming = page.getByRole("dialog", { name: "Name this account" });
      await naming.getByRole("textbox", { name: "Account name" }).fill("Shared");
      await naming.getByRole("button", { name: "Save name" }).click();
      await naming.waitFor({ state: "detached" });
      await page.getByText("Working").waitFor();
    });
    yield* onePassword.change((state) => ({ ...state, app: "locked" }));
    yield* local.up;
    const refused = yield* cli.run(["call", "tools.ledger.list"]);
    expect(`${refused.stdout}${refused.stderr}`).toContain("Unlock 1Password");
    yield* web.signIn(yield* local.personLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    const before = (yield* onePassword.commands).length;
    yield* web.act("look at the accounts", async (page) => {
      await page.reload();
      await page.getByText("1Password is locked.").waitFor();
    });
    const locked = yield* web.checkpoint("locked");
    expect(locked).toContain("Unlock 1Password, then try again.");
    expect(locked).not.toContain("Working");
    expect((yield* onePassword.commands).length).toBe(before);
    yield* onePassword.change((state) => ({ ...state, app: "unlocked" }));
    yield* web.act("try again", (page) => page.getByRole("button", { name: "Try again" }).click());
    yield* web.act("see it working", (page) => page.getByText("Working").waitFor());
    const working = yield* web.checkpoint("working");
    expect(working).not.toContain("Unlock 1Password");
  }),
);
