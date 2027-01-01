import { AccountsPage, DashboardProvider } from "./accounts-server.ts";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AccountId, OwnerId, ProviderId } from "@executor-js/sdk";
import type { AccountSummary, Inventory } from "@executor-js/ui/contracts/dashboard";
import type { CatalogIcons } from "@executor-js/ui/contracts/icons";
import { Effect } from "effect";
import { Atom, AsyncResult } from "effect/reactivity";
import { JSDOM } from "jsdom";
import { type ComponentProps, createElement } from "react";
import { renderToString } from "react-dom/server";
import declarations from "./accounts-ui.verifies.ts";

const listed = (signIn: NonNullable<AccountSummary["signIn"]>) => {
  const inventory: Inventory = {
    apps: [],
    links: [],
    appLinks: [],
    accounts: [
      {
        id: AccountId.make("acc_listed"),
        provider: ProviderId.make("prv_service"),
        method: "token",
        label: "Notebook",
        description: null,
        owner: OwnerId.make("local"),
        createdAt: new Date(0),
        signIn,
      },
    ],
  };
  const page: ComponentProps<typeof DashboardProvider> = {
    catalogIcons: Atom.make<CatalogIcons>({
      settled: true,
      byPackage: new Map(),
      byName: new Map(),
    }),
    AppLink: () => null,
    AccountLink: () => null,
    children: createElement(AccountsPage<never>, {
      query: Atom.make(AsyncResult.success(inventory)),
      Failure: () => null,
    }),
  };
  const html = renderToString(createElement(DashboardProvider, page));
  return new JSDOM(html).window.document.querySelector(".inventory-row")?.textContent;
};

tests(declarations, {
  "one-password-account-says-where-to-reconnect": property(
    {},
    () =>
      Effect.sync(() => {
        expect(listed({ state: "reconnect", reason: "one_password" })).toContain(
          "This account used 1Password, which Executor no longer supports. Reconnect it on the app’s Accounts tab and enter the key.",
        );
        const saved = listed({ state: "saved", reconnectAt: null });
        expect(saved).toContain("Notebook");
        expect(saved).not.toContain("1Password");
      }),
    { runs: 1 },
  ),
});
