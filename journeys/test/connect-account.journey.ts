import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { connect, name, rejected } from "../src/journeys/connect-account.ts";
import { enterToken } from "./support/accounts.ts";
import { openAppTab } from "./support/dashboard.ts";
import { addNotebook } from "./support/notebook.ts";

journey(connect, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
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
    yield* web.act("close", (page) =>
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
    yield* web.checkpoint("tools-load");
    yield* web.act("open Accounts", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Accounts/ })
        .click(),
    );
    yield* web.act("see the account listed with Ledger", (page) =>
      page.getByRole("link", { name: "Working Ledger" }).waitFor(),
    );
  }),
);

journey(rejected, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* web.act("open Connect new account", (page) =>
      page.getByRole("button", { name: "Connect new account" }).click(),
    );
    yield* enterToken(web, "bad-token");
    const tree = yield* web.checkpoint("rejected");
    expect(tree).toContain("Notebook service rejected these credentials");
    expect(tree).toContain('button "Copy fix prompt"');
    yield* web.act("close the form", (page) =>
      page.getByRole("dialog").getByRole("button", { name: "Close" }).click(),
    );
    yield* web.act("see Ledger still needs an account", (page) =>
      page.getByText("Link an account to use this app.").waitFor(),
    );
    yield* web.settled;
    const accounts = yield* web.read("count the saved accounts", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Accounts/ })
        .textContent(),
    );
    expect(accounts).toBe("Accounts1");
  }),
);

journey(name, ({ local, cli, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Ledger", deploy: true, account: true });
    yield* web.signIn(yield* local.signInLink);
    yield* openAppTab(web, local, "Ledger", "Accounts");
    yield* web.act("open Connect new account", (page) =>
      page.getByRole("button", { name: "Connect new account" }).click(),
    );
    yield* enterToken(web, "good-token");
    yield* web.act("continue", (page) =>
      page.getByRole("button", { name: "Continue", exact: true }).click(),
    );
    yield* web.act("name the account", (page) =>
      page
        .getByRole("dialog", { name: "Name this account" })
        .getByRole("textbox", { name: "Account name" })
        .fill("Kitchen notebook"),
    );
    yield* web.checkpoint("naming");
    yield* web.act("save the name", (page) =>
      page.getByRole("button", { name: "Save name" }).click(),
    );
    yield* web.act("open Accounts", (page) =>
      page
        .getByRole("navigation", { name: "Main navigation" })
        .getByRole("link", { name: /^Accounts/ })
        .click(),
    );
    yield* web.act("see the label", (page) =>
      page.getByRole("button", { name: "Manage Kitchen notebook" }).waitFor(),
    );
  }),
);
