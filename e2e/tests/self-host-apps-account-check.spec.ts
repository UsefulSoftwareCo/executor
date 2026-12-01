import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import {
  AccountsPage,
  CheckAnswer,
  accountCheckApp,
  revokedMessage,
  timedOutMessage,
} from "../support/account-check-app.ts";
import { Browser } from "../support/browser.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const Linked = Schema.Struct({ id: Schema.String });
const fingerprint = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 12);

layer(HostedLive, { excludeTestServices: true })("Self-host account checks", (it) => {
  it.effect(
    scenarios.selfHostAppsAccountCheckFailures.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, startConnection } = yield* selfHostAppsHostSetup;
          const linkKey = (name: string, value: string) =>
            Effect.gen(function* () {
              const { connection } = yield* startConnection(actors.owner, app.id, name);
              const submitted = yield* api.request(
                actors.owner,
                "POST",
                `${prefix}/connections/${connection}/submit`,
                { method: "key", label: `${name} account`, fields: { api_key: value } },
              );
              expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
              return (yield* body(Linked, submitted)).id;
            });
          const browser = yield* Browser;
          const app = yield* deploy(
            actors.owner,
            `Account check ${randomUUID().slice(0, 8)}`,
            accountCheckApp("account-check"),
          );
          const base = `/dashboard/api/apps-host/apps/${app.id}`;
          const token = `revoked-${randomUUID()}`;
          const keyAccount = yield* linkKey("key", token);
          const checked = yield* api.request(actors.owner, "POST", `${base}/accounts/key/check`, {
            account: keyAccount,
          });
          expect(checked.status, JSON.stringify(checked.body)).toBe(200);
          const carries = JSON.stringify(checked.body).includes(token);
          expect(
            { carries, fingerprint: fingerprint(token) },
            "the check's answer does not carry the token it was handed",
          ).toEqual({ carries: false, fingerprint: fingerprint(token) });
          expect(
            yield* body(CheckAnswer, checked),
            "a check that fails says its own kind and message, the token replaced",
          ).toEqual({ status: "failed", kind: "unauthorized", message: revokedMessage });

          const slowAccount = yield* linkKey("slow", `slow-${randomUUID()}`);
          const slow = yield* api.request(actors.owner, "POST", `${base}/accounts/slow/check`, {
            account: slowAccount,
          });
          expect(slow.status, JSON.stringify(slow.body)).toBe(200);
          expect(
            yield* body(CheckAnswer, slow),
            "a check that does not finish in time could not verify the account",
          ).toEqual({ status: "failed", kind: "unverified", message: timedOutMessage });

          const page = yield* api.request(actors.owner, "GET", `${base}/accounts`);
          expect(
            JSON.stringify(page.body).includes(token),
            "the accounts page never shows the token",
          ).toBe(false);
          const read = yield* body(AccountsPage, page);
          const linkOf = (name: string) =>
            read.accounts.find((account) => account.name === name)?.links[0];
          expect(read.accounts.map((account) => account.provider.checked)).toEqual([true, true]);
          expect(linkOf("key"), "an unauthorized check asks the person to reconnect").toMatchObject(
            {
              needsReconnection: true,
              check: { status: "failed", kind: "unauthorized", message: revokedMessage },
            },
          );
          expect(linkOf("slow"), "a check that timed out asks nobody to reconnect").toMatchObject({
            needsReconnection: false,
            check: { status: "failed", kind: "unverified", message: timedOutMessage },
          });

          yield* browser.login(actors.owner);
          yield* browser.use("Open the app's accounts", (page) =>
            page.goto(`/org/${actors.organization.slug}/apps/${app.id}?view=accounts`),
          );
          expect(
            yield* browser.use("Read the failed check on the accounts panel", (page) =>
              page
                .getByText(`Check failed: ${revokedMessage}`, { exact: true })
                .waitFor({ timeout: 30_000 })
                .then(() => true),
            ),
            "the panel shows the check's own message",
          ).toBe(true);
          expect(
            yield* browser.use("Read the unverified check on the accounts panel", (page) =>
              page
                .getByText(`Could not check: ${timedOutMessage}`, { exact: true })
                .waitFor({ timeout: 30_000 })
                .then(() => true),
            ),
            "the panel says a timed-out check could not verify the account",
          ).toBe(true);
          expect(
            yield* browser
              .use("Read the panel's text for the token", (page) =>
                page.locator("body").innerText(),
              )
              .pipe(Effect.map((text) => text.includes(token))),
            "the panel never shows the token",
          ).toBe(false);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    180_000,
  );
});
