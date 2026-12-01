import { expect, layer } from "@effect/vitest";
import { randomUUID } from "node:crypto";
import { Effect, Schedule, Schema } from "effect";
import { scenarios } from "../test-plan.ts";
import { recheckManifest, recheckSource } from "../support/recheck-app.ts";
import { body, type Session } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Evidence } from "../support/evidence.ts";
import { fakeOAuthService } from "../support/fake-oauth-service.ts";
import { asPlainMember, selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const PageAccounts = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      links: Schema.Array(
        Schema.Struct({
          account: Schema.String,
          state: Schema.String,
          checking: Schema.Boolean,
          check: Schema.NullOr(Schema.Struct({ status: Schema.String })),
        }),
      ),
    }),
  ),
});

layer(HostedLive, { excludeTestServices: true })(
  "Self-host app accounts, re-checked on opening",
  (it) => {
    it.effect(scenarios.selfHostAppsAccountsRecheck.title, (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, linkKey, setAudience } = yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const service = yield* fakeOAuthService;
          const owner = actors.owner,
            member = actors.admin;
          yield* asPlainMember(member);
          const app = yield* deploy(owner, `Recheck ${randomUUID().slice(0, 8)}`, [
            { path: "index.ts", content: recheckSource(service.origin) },
            recheckManifest,
          ]);
          yield* setAudience(app.id, { kind: "everyone" });
          const work = yield* linkKey(owner, app.id, "mail", "recheck-work-key");
          const home = yield* linkKey(owner, app.id, "mail", "recheck-home-key");
          const single = yield* linkKey(owner, app.id, "single", "recheck-single-key");
          const theirs = yield* linkKey(member, app.id, "mail", "recheck-member-key");
          const owners = [work, home, single];

          const pages = `/dashboard/api/apps-host/apps/${app.id}`;
          const open = (actor: Session, label: string) =>
            Effect.gen(function* () {
              const started = Date.now();
              const reply = yield* api.request(actor, "GET", `${pages}/accounts`);
              const elapsedMs = Date.now() - started;
              expect(reply.status, JSON.stringify(reply.body)).toBe(200);
              const page = yield* body(PageAccounts, reply);
              yield* evidence.json(`${label}.json`, { elapsedMs, page });
              return { elapsedMs, links: page.accounts.flatMap((slot) => slot.links) };
            });
          const checksOf = (account: string) =>
            Effect.map(
              service.heard,
              (heard) =>
                heard.filter((entry) => entry.hook === "check" && entry.cause === account).length,
            );
          const counts = (accounts: ReadonlyArray<string>) => Effect.forEach(accounts, checksOf);
          const settled = (accounts: ReadonlyArray<string>, expected: ReadonlyArray<number>) =>
            counts(accounts).pipe(
              Effect.flatMap((found) =>
                found.every((count, index) => count >= (expected[index] ?? 0))
                  ? Effect.succeed(found)
                  : Effect.fail("not yet" as const),
              ),
              Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
            );

          yield* settled([...owners, theirs], [1, 1, 1, 1]);
          yield* Effect.sleep("500 millis");
          const fresh = yield* open(owner, "owner-panel-just-after-linking");
          expect(fresh.links.filter((link) => link.checking)).toEqual([]);

          yield* Effect.sleep("16 seconds");
          const ownersBefore = yield* counts(owners);
          const theirsBefore = yield* checksOf(theirs);
          const byMember = yield* open(member, "member-panel-after-the-window");
          expect(
            byMember.links.filter((link) => link.checking).map((link) => link.account),
            "a member's panel re-checks only the account the member may check: their own",
          ).toEqual([theirs]);
          yield* settled([theirs], [theirsBefore + 1]);
          expect(
            yield* counts(owners),
            "a member's panel never runs a check for the owner's accounts",
          ).toEqual(ownersBefore);

          const [first, second] = yield* Effect.all(
            [open(owner, "owner-panel-once"), open(owner, "owner-panel-twice")],
            { concurrency: 2 },
          );
          for (const opened of [first, second])
            expect(opened.elapsedMs, "the panel does not wait for the 2 s checks").toBeLessThan(
              1_500,
            );
          const pressed = yield* api.request(owner, "POST", `${pages}/accounts/mail/check`, {
            account: work,
          });
          expect(pressed.status, JSON.stringify(pressed.body)).toBe(200);
          expect(pressed.body).toMatchObject({ status: "ok" });
          expect(
            [...first.links, ...second.links]
              .filter((link) => link.checking)
              .map((link) => link.account)
              .sort(),
            "each of the owner's stale accounts is re-checked by exactly one of two panels opened together",
          ).toEqual([...owners].sort());
          yield* settled(
            owners,
            ownersBefore.map((count) => count + 1),
          );
          yield* Effect.sleep("3 seconds");
          const final = yield* counts(owners);
          yield* evidence.json("checks-per-account.json", {
            owners,
            theirs,
            ownersBefore,
            final,
            theirsAfter: yield* checksOf(theirs),
          });
          expect(
            final.map((count, index) => count - (ownersBefore[index] ?? 0)),
            "each account was checked once, never twice at once, even with Check pressed meanwhile",
          ).toEqual([1, 1, 1]);
          expect(
            yield* checksOf(theirs),
            "the member's account was checked once, by their own panel",
          ).toBe(theirsBefore + 1);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    );
  },
);
