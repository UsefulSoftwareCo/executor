import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { list, search } from "../src/journeys/browse-accounts.ts";
import { connectAccount } from "./support/accounts.ts";
import { openAccounts, openAppTab } from "./support/dashboard.ts";
import { addNotebook } from "./support/notebook.ts";

journey(search, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("open Accounts", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Accounts/ })
        .click(),
    );
    yield* web.act("see the built-in account", (page) =>
      page.getByRole("button", { name: "Manage Local Executor" }).waitFor(),
    );
    const searchBox = (page: Parameters<Parameters<typeof web.act>[1]>[0]) =>
      page.getByRole("textbox", { name: "Search accounts…" });
    yield* web.act("search by provider", (page) => searchBox(page).fill("executor"));
    yield* web.settled;
    const found = yield* web.read("read the matching accounts", (page) =>
      page.getByRole("button", { name: /^Manage / }).allTextContents(),
    );
    expect(found.length).toBe(1);
    yield* web.act("search for something absent", (page) => searchBox(page).fill("zzz"));
    yield* web.act("see no matches", (page) =>
      page.getByRole("heading", { level: 2, name: "No matching accounts" }).waitFor(),
    );
    const tree = yield* web.checkpoint("no-match");
    expect(tree).not.toContain("Local Executor");
    yield* web.act("clear the search", (page) =>
      page.getByRole("button", { name: "Clear search" }).click(),
    );
    yield* web.act("see the built-in account again", (page) =>
      page.getByRole("button", { name: "Manage Local Executor" }).waitFor(),
    );
  }),
);

journey(list, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* connectAccount(web, "Kitchen notebook");
    yield* openAccounts(web);
    yield* web.act("see the account listed", (page) =>
      page.getByRole("button", { name: "Manage Kitchen notebook" }).waitFor(),
    );
    const tree = yield* web.checkpoint("listed");
    expect(tree).toContain('link "Working Ledger"');
  }),
);
