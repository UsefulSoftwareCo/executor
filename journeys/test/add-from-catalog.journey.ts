import { expect } from "@effect/vitest";
import type { CatalogApp, CliDriver } from "@executor-js/lab";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { frameworkVersion } from "../src/implementation/fixtures.ts";
import { add, nameTaken, search } from "../src/journeys/add-from-catalog.ts";
import { connectAccount } from "./support/accounts.ts";
import { addNotebook, notebookFiles } from "./support/notebook.ts";

const catalogApp = (
  version: string,
  entry: { readonly id: string; readonly name: string; readonly description: string },
): CatalogApp => {
  const files = notebookFiles(version, true);
  return {
    ...entry,
    package: entry.id,
    auth: [{ method: "token", kind: "secrets", label: "Notebook token" }],
    files: {
      ...files,
      "package.json": `${JSON.stringify({ name: entry.id, private: true, type: "module", dependencies: { apps: version } }, null, 2)}\n`,
    },
  };
};

const shelf = (cli: CliDriver) =>
  frameworkVersion(cli).pipe(
    Effect.map((version) => [
      catalogApp(version, {
        id: "ledger",
        name: "Ledger",
        description: "Keep accounts of notes, signed in with a token.",
      }),
      catalogApp(version, {
        id: "journal",
        name: "Journal",
        description: "Write a daily diary.",
      }),
      catalogApp(version, {
        id: "almanac",
        name: "Almanac",
        description: "Look things up.",
      }),
    ]),
  );

const openCatalog = { name: "open the catalog from its address" } as const;

journey(search, ({ catalog, cli, local, web }) =>
  Effect.gen(function* () {
    yield* catalog.publish(yield* shelf(cli));
    yield* web.signIn(yield* local.signInLink);
    yield* web.act(openCatalog.name, async (page) => {
      await page.goto(`${local.origin}/apps/add`);
      await page.getByRole("button", { name: "Add Almanac" }).waitFor();
    });
    const listed = yield* web.checkpoint("listed");
    expect(listed).toContain("3 apps");
    yield* web.act("search for ledg", async (page) => {
      await page.getByPlaceholder("Search apps…").fill("ledg");
      await page
        .getByText(/^\d+ apps$/u)
        .filter({ hasNotText: "3 apps" })
        .waitFor();
    });
    yield* web.checkpoint("narrowed");
    yield* web.act("clear the search", async (page) => {
      await page.getByPlaceholder("Search apps…").fill("");
      await page.getByText("3 apps").waitFor();
    });
    yield* web.checkpoint("cleared");
  }),
);

journey(add, ({ catalog, cli, local, web }) =>
  Effect.gen(function* () {
    yield* catalog.publish(yield* shelf(cli));
    yield* web.signIn(yield* local.signInLink);
    yield* web.act(openCatalog.name, async (page) => {
      await page.goto(`${local.origin}/apps/add`);
      await page.getByRole("button", { name: "Add Ledger" }).waitFor();
    });
    yield* web.act("add Ledger, then open it", async (page) => {
      await page.getByRole("button", { name: "Add Ledger" }).click();
      await page.getByRole("link", { name: "Open", exact: true }).click();
      await page.getByRole("button", { name: "Connect new account" }).waitFor();
    });
    yield* web.checkpoint("setup");
    yield* connectAccount(web, "Ledger keeper");
    yield* web.act("open Ledger's Tools tab", async (page) => {
      await page.goto(`${local.origin}/apps`);
      await page.getByRole("link", { name: "Open Ledger" }).click();
      await page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: "Tools" })
        .click();
      await page.getByRole("button", { name: "record", exact: true }).waitFor();
    });
    const tools = yield* web.checkpoint("tools");
    expect(tools).toContain('button "double"');
    expect((yield* catalog.exchanges).map((exchange) => exchange.path)).toContain(
      "/apps/ledger.json",
    );
  }),
);

journey(nameTaken, ({ catalog, cli, local, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: false, account: false });
    yield* catalog.publish(yield* shelf(cli));
    yield* web.signIn(yield* local.signInLink);
    yield* web.act(openCatalog.name, async (page) => {
      await page.goto(`${local.origin}/apps/add`);
      await page.getByRole("button", { name: "Add Ledger" }).waitFor();
    });
    yield* web.act("add Ledger", async (page) => {
      await page.getByRole("button", { name: "Add Ledger" }).click();
      await page
        .getByRole("dialog", { name: "Choose another name" })
        .or(page.getByRole("alert"))
        .or(page.getByRole("link", { name: "Open", exact: true }))
        .first()
        .waitFor();
    });
    yield* web.checkpoint("choose-name");
    yield* web.act("cancel and open Apps", async (page) => {
      await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
      await page.getByRole("dialog").waitFor({ state: "detached" });
      await page.goto(`${local.origin}/apps`);
      await page.getByRole("link", { name: "Open Ledger" }).waitFor();
    });
    const apps = yield* web.checkpoint("one-app");
    expect(apps.match(/link "Open Ledger, not deployed yet"/gu)).toHaveLength(1);
  }),
);
