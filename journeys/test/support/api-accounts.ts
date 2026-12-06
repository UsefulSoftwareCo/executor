import { expect } from "@effect/vitest";
import type { ApiDriver, ApiShaping } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import type { Page } from "playwright";

export type { Page };
import {
  answers,
  decoded,
  deployNew,
  frameworkVersion,
  isLocal,
  lateRepository,
} from "./api-apps.ts";
import { managedAccountLeftOut, managedAppLeftOut, managedLinkLeftOut } from "./managed.ts";
import { notebookFiles } from "./notebook.ts";

export const oneTimeLink: ApiShaping = {
  redacted: [{ field: "url", because: "it carries the connection form's one-time token" }],
};

const Link = Schema.Struct({ url: Schema.String });
const connectionOf = (url: string) => /con_[0-9a-f-]+/u.exec(url)?.[0] ?? "missing";
const accountOf = (text: string) => /acc_[0-9a-zA-Z-]+/u.exec(text)?.[0] ?? "missing";

export const deployLedger = (api: ApiDriver) =>
  Effect.gen(function* () {
    const version = yield* frameworkVersion(api);
    return (yield* deployNew(api, "Ledger", notebookFiles(version, true))).id;
  });

export const connectionLink = (api: ApiDriver, app: string) =>
  Effect.gen(function* () {
    const created = yield* api.request(
      "POST",
      isLocal(api)
        ? `/account-connect/api/apps/${app}/accounts/user/notebook/connections`
        : `${api.base}/apps/${app}/accounts/user/notebook/connections`,
      { body: {}, ...oneTimeLink },
    );
    yield* answers(created, 200);
    const url = (yield* decoded(created, Link)).url;
    return { url, connection: connectionOf(url) };
  });

export const connectionPath = (api: ApiDriver, connection: string) =>
  isLocal(api) ? `/v1/account-connections/${connection}` : `${api.base}/connections/${connection}`;

export const readConnection = (api: ApiDriver, connection: string) =>
  Effect.gen(function* () {
    const read = yield* api.request("GET", connectionPath(api, connection));
    yield* answers(read, 200);
    return read;
  });

export const connectionStatus = (body: unknown) =>
  Schema.decodeUnknownEffect(Schema.Struct({ state: Schema.Struct({ status: Schema.String }) }))(
    body,
  ).pipe(Effect.map((connection) => connection.state.status));

export const submitToken = (api: ApiDriver, connection: string, label: string) =>
  Effect.gen(function* () {
    const submitted = yield* api.request(
      "POST",
      isLocal(api)
        ? "/v1/account-connections/submit"
        : `${api.base}/connections/${connection}/submit`,
      {
        body: {
          ...(isLocal(api) ? { connection } : {}),
          method: "token",
          fields: { token: "good-token" },
          label,
        },
      },
    );
    yield* answers(submitted, 200);
    return accountOf(submitted.text);
  });

export const connectedAccount = (api: ApiDriver, app: string, label: string) =>
  Effect.gen(function* () {
    const link = yield* connectionLink(api, app);
    const account = yield* submitToken(api, link.connection, label);
    expect(account).toMatch(/^acc_/u);
    return account;
  });

export const accountsPath = (api: ApiDriver) =>
  isLocal(api) ? "/v1/accounts?owner=local" : `${api.base}/inventory`;

export const accountPath = (api: ApiDriver, account: string) =>
  isLocal(api) ? `/v1/accounts/${account}` : `${api.base}/accounts/${account}`;

export const accountsListing = (api: ApiDriver) =>
  Effect.gen(function* () {
    const listed = yield* api.request("GET", accountsPath(api), {
      unorderedBy: isLocal(api) ? { key: "label" } : { key: "label", at: "accounts" },
      ...(isLocal(api)
        ? {}
        : {
            ...lateRepository,
            leftOut: [
              managedAppLeftOut(api, "apps"),
              managedAccountLeftOut(api),
              managedLinkLeftOut(api, "links"),
            ],
          }),
    });
    yield* answers(listed, 200);
    return listed;
  });

export interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, unknown>;
}

export interface Checkpoints {
  readonly checkpoint: (id: "renamed" | "removed") => Effect.Effect<string, unknown>;
}

export const fillTheForm = (web: Web, url: string) =>
  Effect.gen(function* () {
    yield* web.act("open the link the API returned", (page) => page.goto(url));
    yield* web.act("enter a working token and save", async (page) => {
      await page.getByRole("textbox", { name: /^Token/u }).fill("good-token");
      await page.getByRole("button", { name: "Connect account" }).click();
    });
    yield* web.act("see the account connected", (page) =>
      page.getByRole("heading", { level: 1, name: "Account connected" }).waitFor(),
    );
  });
