import { expect } from "@effect/vitest";
import type { ApiDriver } from "@executor-js/lab";
import { Effect, Redacted } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { link, list, manage } from "../src/journeys/api-accounts.ts";
import { answers } from "./support/api-apps.ts";
import {
  accountPath,
  accountsListing,
  accountsPath,
  connectedAccount,
  connectionLink,
  connectionStatus,
  deployLedger,
  fillTheForm,
  type Checkpoints,
  type Page,
  type Web,
  readConnection,
} from "./support/api-accounts.ts";
import { openSignedIn } from "./support/hosted.ts";

const wrongKey = { label: "a key this server never issued", value: Redacted.make("not-a-key") };

const linkBefore = (api: ApiDriver) =>
  Effect.gen(function* () {
    const app = yield* deployLedger(api);
    const created = yield* connectionLink(api, app);
    expect(created.url.startsWith(api.url)).toBe(true);
    const pending = yield* readConnection(api, created.connection);
    expect(yield* connectionStatus(pending.body)).toBe("pending");
    return created;
  });

const linkAfter = (api: ApiDriver, connection: string) =>
  Effect.gen(function* () {
    const done = yield* readConnection(api, connection);
    expect(yield* connectionStatus(done.body)).toBe("completed");
    expect(done.text).toMatch(/acc_/u);
    expect(done.text).not.toContain("good-token");
  });

journey(link.local, ({ api, local, web }) =>
  Effect.gen(function* () {
    const created = yield* linkBefore(api);
    yield* web.signIn(yield* local.signInLink);
    yield* fillTheForm(web, created.url);
    yield* web.checkpoint("connected");
    yield* linkAfter(api, created.connection);
  }),
);

for (const declaration of [link.cloud, link.selfHost])
  journey(declaration, ({ api, hosted, web }) =>
    Effect.gen(function* () {
      const created = yield* linkBefore(api);
      yield* openSignedIn(web, hosted);
      yield* web.act("open the link the API returned", (page) => page.goto(created.url));
      yield* web.act("enter a working token, validate it and continue", async (page) => {
        const dialog = page.getByRole("dialog", { name: "Connect Notebook service" });
        await dialog.getByRole("textbox", { name: /^Token/u }).fill("good-token");
        await dialog.getByRole("button", { name: "Validate" }).click();
        await dialog.getByRole("button", { name: "Continue", exact: true }).click();
      });
      yield* web.act("keep the account's name", async (page) => {
        const naming = page.getByRole("dialog", { name: "Name this account" });
        await naming.getByRole("button", { name: "Save name" }).click();
        await naming.waitFor({ state: "detached" });
      });
      yield* web.checkpoint("connected");
      yield* linkAfter(api, created.connection);
    }),
  );

for (const declaration of [list.local, list.cloud, list.selfHost])
  journey(declaration, ({ api }) =>
    Effect.gen(function* () {
      const app = yield* deployLedger(api);
      const account = yield* connectedAccount(api, app, "Kitchen notebook");
      const listed = yield* accountsListing(api);
      expect(listed.text).toContain(account);
      expect(listed.text).toContain("Kitchen notebook");
      expect(listed.text).toMatch(/"provider":"prv_/u);
      expect(listed.text).not.toContain("good-token");
      const missing = yield* api.request("GET", accountsPath(api), { credential: "none" });
      yield* answers(missing, 401);
      const wrong = yield* api.request("GET", `${api.base}/accounts/${account}`, {
        credential: wrongKey,
      });
      yield* answers(wrong, 401);
    }),
  );

const manageBody = (
  api: ApiDriver,
  web: Web & Checkpoints,
  open: (app: string) => Effect.Effect<void, unknown>,
  reopened: (page: Page) => Promise<unknown>,
) =>
  Effect.gen(function* () {
    const app = yield* deployLedger(api);
    const account = yield* connectedAccount(api, app, "Pantry");
    const renamed = yield* api.request("PATCH", accountPath(api, account), {
      body: { label: "Kitchen notebook" },
    });
    yield* answers(renamed, 200);
    expect(renamed.body).toMatchObject({ label: "Kitchen notebook" });
    const read = yield* api.request("GET", accountPath(api, account));
    expect(read.text).toContain('"label":"Kitchen notebook"');
    const checked = yield* api.request("POST", `${accountPath(api, account)}/health`, {
      body: { apps: [app] },
    });
    yield* answers(checked, 200);
    expect(checked.text).toContain('"status":"healthy"');
    yield* open(app);
    yield* web.act("see the account under its name", (page) =>
      page.getByText("Kitchen notebook").or(page.getByText("Pantry")).first().waitFor(),
    );
    const shown = yield* web.checkpoint("renamed");
    expect(shown).toContain("Kitchen notebook");
    const removed = yield* api.request("DELETE", accountPath(api, account));
    yield* answers(removed, 200);
    if (api.host === "local") {
      const gone = yield* api.request("GET", accountPath(api, account));
      yield* answers(gone, 404);
    }
    yield* web.act("reload the page", (page) => page.reload());
    yield* web.act("see the page again", reopened);
    const after = yield* web.checkpoint("removed");
    expect(after).not.toContain("Kitchen notebook");
  });

journey(manage.local, ({ api, local, web }) =>
  Effect.gen(function* () {
    yield* manageBody(
      api,
      web,
      () =>
        Effect.gen(function* () {
          yield* web.signIn(yield* local.signInLink);
          yield* web.act("open Accounts", (page) =>
            page
              .getByRole("navigation", { name: "Main navigation" })
              .getByRole("link", { name: /^Accounts/u })
              .click(),
          );
        }),
      (page) => page.getByRole("heading", { level: 1, name: /^Accounts/u }).waitFor(),
    );
    const listing = yield* api.request("GET", "/v1/accounts?owner=executor-local");
    yield* answers(listing, 200);
    const builtIn = /"id":"(acc_[^"]+)"/u.exec(listing.text)?.[1] ?? "missing";
    const kept = yield* api.request("DELETE", accountPath(api, builtIn));
    yield* answers(kept, 403);
  }),
);

for (const declaration of [manage.cloud])
  journey(declaration, ({ api, hosted, web }) =>
    manageBody(
      api,
      web,
      (app) =>
        openSignedIn(
          web,
          hosted,
          `/org/${hosted.organization?.slug ?? ""}/apps/${app}?view=accounts`,
        ),
      (page) => page.getByRole("heading", { level: 1, name: /Ledger/u }).waitFor(),
    ),
  );
