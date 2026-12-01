import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { recheckManifest as manifest, recheckSource as source } from "../support/recheck-app.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { fakeOAuthService } from "../support/fake-oauth-service.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Connection = Schema.Struct({ id: Schema.String });
const Completed = Schema.Struct({ id: Schema.String });
const PageAccounts = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      links: Schema.Array(
        Schema.Struct({
          account: Schema.String,
          state: Schema.String,
          checking: Schema.Boolean,
          check: Schema.NullOr(Schema.Struct({ status: Schema.String, checkedAt: Schema.Unknown })),
        }),
      ),
    }),
  ),
});
const pages = "/dashboard/api/apps-host/apps";

layer(TestLive, { excludeTestServices: true })(
  "Local app accounts, re-checked on opening",
  (it) => {
    it.effect(scenarios.localAppsAccountsRecheck.title, (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target,
            evidence = yield* Evidence;
          const service = yield* fakeOAuthService;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
            session.send(method, path, payload, headers);
          const deployed = yield* send("POST", "/v1/apps/deploy", {
            owner: "local",
            name: "Recheck probe",
            files: [{ path: "index.ts", content: source(service.origin) }, manifest],
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() => send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.orDie));

          const link = (requirement: string, value: string, label: string) =>
            Effect.gen(function* () {
              const connection = yield* body(
                Connection,
                yield* send("POST", "/v1/account-connections", {
                  owner: "local",
                  target: { app: app.id, requirement, scope: "user" },
                }),
              );
              const submitted = yield* send("POST", "/v1/account-connections/submit", {
                connection: connection.id,
                owner: "local",
                method: "key",
                label,
                fields: { api_key: value },
              });
              expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
              return (yield* body(Completed, submitted)).id;
            });
          const work = yield* link("mail", "recheck-work-key", "Work");
          const home = yield* link("mail", "recheck-home-key", "Home");
          const single = yield* link("single", "recheck-single-key", "Single");
          const accounts = [work, home, single];

          const open = (label: string) =>
            Effect.gen(function* () {
              const started = Date.now();
              const reply = yield* send("GET", `${pages}/${app.id}/accounts`);
              const elapsedMs = Date.now() - started;
              expect(reply.status, JSON.stringify(reply.body)).toBe(200);
              const page = yield* body(PageAccounts, reply);
              yield* evidence.json(`${label}.json`, { elapsedMs, page });
              const links = page.accounts.flatMap((slot) => slot.links);
              return { elapsedMs, links };
            });
          const checksOf = (account: string) =>
            Effect.map(
              service.heard,
              (heard) =>
                heard.filter((entry) => entry.hook === "check" && entry.cause === account).length,
            );
          const settled = (expected: ReadonlyArray<number>) =>
            Effect.forEach(accounts, checksOf).pipe(
              Effect.flatMap((counts) =>
                counts.every((count, index) => count >= (expected[index] ?? 0))
                  ? Effect.succeed(counts)
                  : Effect.fail("not yet" as const),
              ),
              Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
            );

          yield* settled([1, 1, 1]);
          yield* Effect.sleep("500 millis");
          const fresh = yield* open("panel-just-after-linking");
          expect(
            fresh.links.filter((entry) => entry.checking),
            "an account checked moments ago is not checked again",
          ).toEqual([]);

          yield* Effect.sleep("16 seconds");
          const before = yield* Effect.forEach(accounts, checksOf);
          const [first, second] = yield* Effect.all(
            [open("panel-opened-once"), open("panel-opened-twice")],
            { concurrency: 2 },
          );
          for (const opened of [first, second])
            expect(
              opened.elapsedMs,
              "opening the panel does not wait for the checks, which take 2 s each",
            ).toBeLessThan(1_500);
          const pressed = yield* send("POST", `${pages}/${app.id}/accounts/mail/check`, {
            account: work,
          });
          yield* evidence.json("check-pressed-during-the-re-check.json", pressed.body);
          expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
          expect(
            pressed.body,
            "pressing Check while that account's re-check runs answers with the running check's result",
          ).toMatchObject({ status: "ok" });
          const marked = [...first.links, ...second.links]
            .filter((entry) => entry.checking)
            .map((entry) => entry.account)
            .sort();
          expect(
            marked,
            "each stale account is re-checked by exactly one of two panels opened together, single and many slots alike",
          ).toEqual([...accounts].sort());

          const after = yield* settled(before.map((count) => count + 1));
          yield* Effect.sleep("3 seconds");
          const final = yield* Effect.forEach(accounts, checksOf);
          yield* evidence.json("checks-per-account.json", { accounts, before, after, final });
          expect(
            final.map((count, index) => count - (before[index] ?? 0)),
            "each account was checked once, never twice at once, even with Check pressed while its re-check ran",
          ).toEqual([1, 1, 1]);
          const again = yield* open("panel-after-the-checks");
          expect(again.links.filter((entry) => entry.checking)).toEqual([]);
          expect(again.links.every((entry) => entry.check?.status === "ok")).toBe(true);
        }),
      ),
    );
  },
);
