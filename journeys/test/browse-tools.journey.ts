import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { list, none, perAccount, reconnect } from "../src/journeys/browse-tools.ts";
import { openAccounts, openAppTab } from "./support/dashboard.ts";
import { addGarden, connectPlot } from "./support/garden.ts";
import { addBlank, addNotebook } from "./support/notebook.ts";
import { connectVault, revokeAtService } from "./support/oauth.ts";
import { addVault } from "./support/vault.ts";

journey(list, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Notebook", "Tools");
    yield* web.act("see the first tool", (page) =>
      page.getByRole("heading", { level: 2, name: "Double", exact: true }).waitFor(),
    );
    const listed = yield* web.checkpoint("listed");
    for (const tool of ["double", "list", "record", "refuse"])
      expect(listed).toContain(`button "${tool}"`);
    expect(listed).toContain("Only reads data");
    yield* web.act("choose record", (page) =>
      page.getByRole("button", { name: "record", exact: true }).click(),
    );
    yield* web.act("see record's inputs", (page) =>
      page.getByRole("heading", { level: 2, name: "Record", exact: true }).waitFor(),
    );
    const inspected = yield* web.checkpoint("inspected");
    expect(inspected).toContain("Makes changes");
    expect(inspected).toContain("The note");
  }),
);

journey(none, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addBlank(cli, "Blank");
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Blank", "Tools");
    yield* web.act("see that there are no tools", (page) =>
      page
        .getByText(/no tools/i)
        .first()
        .waitFor(),
    );
    const tree = yield* web.checkpoint("no-tools");
    expect(tree).not.toContain('button "Run tool"');
  }),
);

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
      await dialog.getByText("Credentials not working").waitFor();
      await dialog.getByRole("button", { name: "Close" }).first().click();
      await dialog.waitFor({ state: "detached" });
    });
    yield* web.act("open Apps", (page) => page.goto(`${local.origin}/apps`));
    yield* openAppTab(web, local, "Vault", "Tools");
    yield* web.act("see what Tools offers", (page) =>
      page
        .getByRole("link", { name: "Reconnect" })
        .or(page.getByRole("button", { name: "whoami", exact: true }))
        .first()
        .waitFor(),
    );
    const needs = yield* web.checkpoint("needs-reconnect");
    expect(needs).toContain("Credentials refused");
    expect(needs).not.toContain("whoami");
    yield* web.act("reconnect Vault from the account's menu", async (page) => {
      await page.getByRole("link", { name: "Reconnect" }).click();
      await page.getByRole("button", { name: "Manage Vault as admin" }).click();
      await page.getByRole("menuitem", { name: "Reconnect" }).click();
      await page
        .getByRole("dialog", { name: "Reconnect account" })
        .getByRole("button", { name: "Reconnect Vault" })
        .click();
      await page.getByRole("button", { name: /admin@localhost/u }).waitFor();
    });
    yield* web.act("approve there as admin", async (page) => {
      await page.getByRole("button", { name: /admin@localhost/u }).click();
      await page.waitForURL((url) => url.origin === local.origin);
      await page.getByRole("dialog", { name: "Reconnect account" }).waitFor({ state: "detached" });
      await page.getByText("Checking…").waitFor({ state: "detached" });
    });
    yield* web.act("open Vault's Tools tab", (page) =>
      page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: "Tools" })
        .click(),
    );
    yield* web.act("see the tools again", (page) =>
      page.getByRole("button", { name: "whoami", exact: true }).waitFor(),
    );
    const reconnected = yield* web.checkpoint("reconnected");
    expect(reconnected).not.toContain("Credentials refused");
    const whoami = yield* cli.run(["call", "tools.vault.whoami"]);
    expect(whoami.rawStdout).toContain('"login": "admin"');
  }),
);

const openGardenTab = (web: Parameters<typeof connectPlot>[0], tab: string) =>
  web.act(`open Garden's ${tab} tab`, (page) =>
    page
      .getByRole("navigation", { name: "App navigation" })
      .getByRole("link", { name: tab })
      .click(),
  );

journey(perAccount, ({ cli, local, web }) =>
  Effect.gen(function* () {
    yield* addGarden(cli);
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Garden", "Accounts");
    yield* connectPlot(web, "herbs", "Herb plot");
    yield* openGardenTab(web, "Tools");
    yield* web.act("see the herb plot's tool", (page) =>
      page.getByRole("button", { name: "basil", exact: true }).waitFor(),
    );
    const herbs = yield* web.checkpoint("herbs");
    expect(herbs).toContain('button "basil"');
    expect(herbs).not.toContain('button "tomato"');
    yield* openGardenTab(web, "Accounts");
    yield* connectPlot(web, "vegetables", "Vegetable plot");
    yield* openGardenTab(web, "Tools");
    yield* web.act("see the tools Tools lists now", (page) =>
      page
        .getByRole("button", { name: "tomato", exact: true })
        .or(page.getByRole("button", { name: "basil", exact: true }))
        .first()
        .waitFor(),
    );
    const both = yield* web.checkpoint("both");
    expect(both).toContain('button "tomato"');
    expect(both).toContain('button "basil"');
  }),
);
