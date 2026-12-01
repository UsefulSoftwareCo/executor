import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import {
  AccountsPage,
  CheckRefusal,
  accountCheckAtLinkApp,
  limitedMessage,
  revokedMessage,
  timedOutMessage,
} from "../support/account-check-app.ts";
import { Browser } from "../support/browser.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Target } from "../support/platform.ts";

const pages = "/dashboard/api/apps-host/apps";
const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String }) });
const Started = Schema.Struct({ id: Schema.String });
const Connection = Schema.Struct({ state: Schema.Struct({ status: Schema.String }) });
const Completed = Schema.Struct({
  state: Schema.Struct({
    status: Schema.Literal("completed"),
    check: Schema.optional(Schema.Struct({ kind: Schema.String, message: Schema.String })),
  }),
});
const LocalLink = Schema.Struct({ connection: Schema.String, url: Schema.String });
const fingerprint = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 12);

layer(TestLive, { excludeTestServices: true })("Local account checks at link", (it) => {
  it.effect(
    scenarios.localAppsAccountCheckAtLink.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
            session.send(method, path, payload, headers);
          const deployed = yield* send("POST", "/v1/apps/deploy", {
            owner: "local",
            name: `Check at link ${randomUUID().slice(0, 8)}`,
            files: accountCheckAtLinkApp("account-check-at-link"),
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));
          const start = Effect.flatMap(
            send("POST", "/v1/account-connections", {
              owner: "local",
              target: { app: app.id, requirement: "key", scope: "user" },
            }),
            (started) => body(Started, started),
          );
          const submit = (connection: string, value: string) =>
            send("POST", "/v1/account-connections/submit", {
              connection,
              owner: "local",
              method: "key",
              label: "Keyed account",
              fields: { api_key: value },
            });
          const links = Effect.flatMap(send("GET", `${pages}/${app.id}/accounts`), (page) =>
            body(AccountsPage, page),
          ).pipe(
            Effect.map(
              (read) => read.accounts.find((account) => account.name === "key")?.links ?? [],
            ),
          );
          const checkOf = (account: string, kind: string) =>
            links.pipe(
              Effect.map((all) => all.find((link) => link.account === account)?.check),
              Effect.filterOrFail(
                (check) => check?.kind === kind,
                () => new Error(`not yet: the ${kind} result`),
              ),
              Effect.retry({ schedule: Schedule.spaced("1 second"), times: 40 }),
            );

          const bad = `bad-${randomUUID()}`;
          const connection = (yield* start).id;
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
          expect(yield* links, "nothing is linked after the refusal").toEqual([]);
          expect(
            (yield* body(
              Connection,
              yield* send("GET", `/v1/account-connections/${connection}?owner=local`),
            )).state.status,
            "the connection stays open for another key",
          ).toBe("pending");
          const good = yield* submit(connection, `good-${randomUUID()}`);
          expect(good.status, JSON.stringify(good.body)).toBe(200);
          expect((yield* links).length, "a good key on the same connection links").toBe(1);

          const limitedConnection = (yield* start).id;
          const limited = yield* submit(limitedConnection, `limited-${randomUUID()}`);
          expect(limited.status, JSON.stringify(limited.body)).toBe(200);
          expect(
            yield* checkOf((yield* body(Started, limited)).id, "rate_limited"),
            "a rate-limited key saves, with the app's warning",
          ).toEqual({ status: "failed", kind: "rate_limited", message: limitedMessage });

          const completedCheck = (id: string) =>
            Effect.map(
              Effect.flatMap(send("GET", `/v1/account-connections/${id}?owner=local`), (read) =>
                body(Completed, read),
              ),
              (read) => read.state.check,
            );
          expect(
            yield* completedCheck(limitedConnection),
            "the save itself carries the warning the check gave before it saved",
          ).toEqual({ kind: "rate_limited", message: limitedMessage });

          const began = Date.now();
          const slowConnection = (yield* start).id;
          const slow = yield* submit(slowConnection, `slow-${randomUUID()}`);
          expect(slow.status, JSON.stringify(slow.body)).toBe(200);
          expect(
            Date.now() - began,
            "a slow check holds the save for its 10 s bound, then saves",
          ).toBeGreaterThan(9_000);
          expect(
            yield* checkOf((yield* body(Started, slow)).id, "unverified"),
            "a check that does not finish saves and could not verify",
          ).toEqual({ status: "failed", kind: "unverified", message: timedOutMessage });
          expect(
            yield* completedCheck(slowConnection),
            "the save carries that the check could not verify the account",
          ).toEqual({ kind: "unverified", message: timedOutMessage });

          const browser = yield* Browser;
          const link = yield* Effect.flatMap(
            send("POST", "/account-connect/api/requests", {
              owner: "local",
              target: { app: app.id, requirement: "form" },
            }),
            (issued) => body(LocalLink, issued),
          );
          const formKey = `bad-${randomUUID()}`;
          yield* browser.use("Open the connection link where the key is pasted", (page) =>
            page.goto(link.url).then(() => page.getByLabel("API key").first().waitFor()),
          );
          yield* browser.use("Paste a key the app's check refuses, and save it", (page) =>
            page
              .getByLabel("API key")
              .first()
              .fill(formKey)
              .then(() =>
                page.getByRole("button", { name: "Connect account", exact: true }).click(),
              ),
          );
          expect(
            yield* browser.use("Read the refusal on the connect page", (page) =>
              page
                .getByText(revokedMessage)
                .first()
                .waitFor({ timeout: 30_000 })
                .then(() => true),
            ),
            "local's connect page shows the app's own message for a refused key",
          ).toBe(true);
          expect(
            yield* browser
              .use("Read the page's text for the key", (page) => page.locator("body").innerText())
              .pipe(Effect.map((text) => text.includes(formKey))),
            "the connect page never shows the key it refused",
          ).toBe(false);
          yield* browser.use("Paste a key the service limits, and save it", (page) =>
            page
              .getByLabel("API key")
              .first()
              .fill(`limited-${randomUUID()}`)
              .then(() =>
                page.getByRole("button", { name: "Connect account", exact: true }).click(),
              ),
          );
          expect(
            yield* browser.use("Read the warning after saving", (page) =>
              page
                .getByText(`Saved. The service answered: ${limitedMessage}`, { exact: true })
                .waitFor({ timeout: 30_000 })
                .then(() => true),
            ),
            "the page where the key was pasted shows the check's warning once it saved",
          ).toBe(true);
        }),
      ),
    240_000,
  );
});
