import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body } from "../support/api.ts";
import {
  AccountsPage,
  CheckRefusal,
  accountCheckAtLinkApp,
  limitedMessage,
  revokedMessage,
  timedOutMessage,
} from "../support/account-check-app.ts";
import { Browser } from "../support/browser.ts";
import { McpClient } from "../support/mcp-client.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const Linked = Schema.Struct({ id: Schema.String });
const Connection = Schema.Struct({ state: Schema.Struct({ status: Schema.String }) });
const fingerprint = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 12);

layer(HostedLive, { excludeTestServices: true })("Self-host account checks at link", (it) => {
  it.effect(
    scenarios.selfHostAppsAccountCheckAtLink.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, prefix, deploy, startConnection } = yield* selfHostAppsHostSetup;
          const browser = yield* Browser;
          const app = yield* deploy(
            actors.owner,
            `Check at link ${randomUUID().slice(0, 8)}`,
            accountCheckAtLinkApp("account-check-at-link"),
          );
          const base = `/dashboard/api/apps-host/apps/${app.id}`;
          const submit = (connection: string, value: string) =>
            api.request(actors.owner, "POST", `${prefix}/connections/${connection}/submit`, {
              method: "key",
              label: "Keyed account",
              fields: { api_key: value },
            });
          const linksOf = (name: string) =>
            Effect.flatMap(api.request(actors.owner, "GET", `${base}/accounts`), (page) =>
              body(AccountsPage, page),
            ).pipe(
              Effect.map(
                (read) => read.accounts.find((account) => account.name === name)?.links ?? [],
              ),
            );

          const bad = `bad-${randomUUID()}`;
          const { connection } = yield* startConnection(actors.owner, app.id, "key");
          const refused = yield* submit(connection, bad);
          expect(
            { carries: JSON.stringify(refused.body).includes(bad), fingerprint: fingerprint(bad) },
            "the refusal does not carry the key it checked",
          ).toEqual({ carries: false, fingerprint: fingerprint(bad) });
          expect(refused.status, JSON.stringify(refused.body)).toBe(422);
          expect(
            yield* body(CheckRefusal, refused),
            "a key the app's check calls revoked is refused before anything is saved, with the app's own message",
          ).toEqual({ _tag: "AccountCheckRefused", kind: "unauthorized", message: revokedMessage });
          expect(yield* linksOf("key"), "nothing is linked after the refusal").toEqual([]);
          expect(
            (yield* body(
              Connection,
              yield* api.request(actors.owner, "GET", `${prefix}/connections/${connection}`),
            )).state.status,
            "the connection stays open for another key",
          ).toBe("pending");
          const good = yield* submit(connection, `good-${randomUUID()}`);
          expect(good.status, JSON.stringify(good.body)).toBe(200);
          yield* body(Linked, good);
          expect((yield* linksOf("key")).length, "a good key on the same connection links").toBe(1);

          const limited = yield* startConnection(actors.owner, app.id, "key");
          const limitedSaved = yield* submit(limited.connection, `limited-${randomUUID()}`);
          expect(limitedSaved.status, JSON.stringify(limitedSaved.body)).toBe(200);
          const limitedAccount = (yield* body(Linked, limitedSaved)).id;
          yield* linksOf("key").pipe(
            Effect.map((links) => links.find((link) => link.account === limitedAccount)?.check),
            Effect.filterOrFail(
              (check) => check?.kind === "rate_limited",
              () => new Error("not yet: the limited key's warning"),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
            Effect.tap((check) =>
              Effect.sync(() =>
                expect(check, "a rate-limited key saves, with the app's warning").toEqual({
                  status: "failed",
                  kind: "rate_limited",
                  message: limitedMessage,
                }),
              ),
            ),
          );

          const slow = yield* startConnection(actors.owner, app.id, "key");
          const started = Date.now();
          const slowSaved = yield* submit(slow.connection, `slow-${randomUUID()}`);
          expect(slowSaved.status, JSON.stringify(slowSaved.body)).toBe(200);
          expect(
            Date.now() - started,
            "a slow check holds the save for its 10 s bound, then saves",
          ).toBeGreaterThan(9_000);
          const slowAccount = (yield* body(Linked, slowSaved)).id;
          yield* linksOf("key").pipe(
            Effect.map((links) => links.find((link) => link.account === slowAccount)?.check),
            Effect.filterOrFail(
              (check) => check?.kind === "unverified",
              () => new Error("not yet: the slow key's result"),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 40 }),
            Effect.tap((check) =>
              Effect.sync(() =>
                expect(check, "a check that does not finish saves and could not verify").toEqual({
                  status: "failed",
                  kind: "unverified",
                  message: timedOutMessage,
                }),
              ),
            ),
          );

          const formKey = `bad-${randomUUID()}`;
          const form = yield* startConnection(actors.owner, app.id, "form");
          yield* browser.login(actors.owner);
          yield* browser.use("Open the connection where the key is pasted", (page) =>
            page.goto(`/org/${actors.organization.slug}/connections/${form.connection}`),
          );
          const dialog = yield* browser.use("The connection dialog opens", (page) => {
            const found = page.getByRole("dialog", { name: "Connect Keyed service", exact: true });
            return found.waitFor({ state: "visible", timeout: 60_000 }).then(() => found);
          });
          yield* browser.use("Paste a key the app's check refuses", () =>
            dialog.getByLabel("API key").first().fill(formKey),
          );
          yield* browser.use("Save the key", () =>
            dialog.getByRole("button", { name: "Validate", exact: true }).click(),
          );
          expect(
            yield* browser.use("Read the refusal in the form", () =>
              dialog
                .getByText(revokedMessage, { exact: true })
                .waitFor({ timeout: 30_000 })
                .then(() => true),
            ),
            "the form where the key was pasted shows the app's own message",
          ).toBe(true);
          expect(
            yield* browser
              .use("Read the page's text for the key", (page) => page.locator("body").innerText())
              .pipe(Effect.map((text) => text.includes(formKey))),
            "the form never shows the key it refused",
          ).toBe(false);
          expect(yield* linksOf("form"), "the refused form saved nothing").toEqual([]);
          yield* browser.use("Paste a key the service limits, and save it", () =>
            dialog
              .getByLabel("API key")
              .first()
              .fill(`limited-${randomUUID()}`)
              .then(() => dialog.getByRole("button", { name: "Validate", exact: true }).click()),
          );
          expect(
            yield* browser.use("Read the warning in the dialog after saving", () =>
              dialog
                .getByText(`Saved. The service answered: ${limitedMessage}`, { exact: true })
                .waitFor({ timeout: 30_000 })
                .then(() => true),
            ),
            "the dialog where the key was pasted shows the check's warning once it saved",
          ).toBe(true);
          expect((yield* linksOf("form")).length, "the limited key saved and linked").toBe(1);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    240_000,
  );
});
