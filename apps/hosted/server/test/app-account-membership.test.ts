import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { ana, ben, one, several, withOrganization } from "../testing/app-account-membership.ts";
import declarations from "./app-account-membership.verifies.ts";

tests(declarations, {
  "served-while-its-owner-is-a-member": property(
    {},
    () =>
      withOrganization((organization) =>
        Effect.gen(function* () {
          const { hosted } = organization;
          const account = yield* organization.connect(ana, one);
          const named = { ...one, accountId: account.id };
          const served = Effect.gen(function* () {
            expect(yield* hosted.token(one)).toBe(account.key);
            expect(yield* hosted.token(named)).toBe(account.key);
            expect(yield* hosted.listed(one)).toEqual([account.key]);
            expect(yield* hosted.owners(one)).toEqual([account.key]);
            expect(yield* hosted.page(one)).toEqual({ linked: true, needsReconnection: [] });
          });
          yield* served;

          yield* organization.leave(ana);
          for (const handled of [false, true]) {
            if (handled) yield* organization.departureHandled(ana);
            expect(yield* hosted.token(one)).toBe("NotLinked");
            expect(yield* hosted.token(named)).toBe("NotLinked");
            expect(yield* hosted.rejected(one, account.key)).toBe("NotLinked");
            expect(yield* hosted.listed(one)).toEqual([]);
            expect(yield* hosted.owners(one)).toEqual([]);
            expect(yield* hosted.page(one)).toEqual({
              linked: false,
              needsReconnection: [account.key],
            });
            expect(yield* organization.storedLinks).toEqual([account.key]);
            expect(yield* organization.unlinkEvents).toEqual([]);
          }

          yield* organization.join(ana);
          yield* served;

          yield* organization.leave(ana);
          const replacement = yield* organization.connect(ben, one);
          expect(yield* hosted.token(one)).toBe(replacement.key);
          const [unlink] = yield* organization.unlinkEvents;
          if (unlink === undefined) throw new Error("replacing the account did not unlink it");
          expect(unlink.label).toBe(account.key);
          yield* hosted.startHook(unlink.id);
          expect(yield* hosted.token(named, unlink.id)).toBe("NotLinked");
          expect((yield* organization.unlinkEvents)[0]?.error).toContain("left the organization");
        }),
      ),
    { runs: 1 },
  ),
  "other-accounts-are-unaffected": property(
    {},
    () =>
      withOrganization((organization) =>
        Effect.gen(function* () {
          const { hosted, local } = organization;
          const first = yield* organization.connect(ana, several);
          const second = yield* organization.connect(ben, several);
          const third = yield* organization.connect(ana, several);
          const own = { name: "own", owner: { kind: "user", userId: ben } } as const;
          const personal = yield* organization.connect(ben, own);
          const all = [first.key, second.key, third.key];
          expect(yield* hosted.listed(several)).toEqual(all);

          yield* organization.leave(ana);
          expect(yield* hosted.token(several)).toBe(second.key);
          expect(yield* hosted.token({ ...several, accountId: second.id })).toBe(second.key);
          expect(yield* hosted.token({ ...several, accountId: first.id })).toBe("NotLinked");
          expect(yield* hosted.listed(several)).toEqual([second.key]);
          expect(yield* hosted.owners(several)).toEqual([second.key]);
          expect(yield* hosted.page(several)).toEqual({
            linked: true,
            needsReconnection: [first.key, third.key],
          });
          expect(yield* hosted.token(own)).toBe(personal.key);

          expect(yield* local.listed(several)).toEqual(all);
          expect(yield* local.owners(several)).toEqual(all);
          for (const account of [first, second, third])
            expect(yield* local.token({ ...several, accountId: account.id })).toBe(account.key);
          expect(yield* local.page(several)).toEqual({ linked: true, needsReconnection: [] });
        }),
      ),
    { runs: 1 },
  ),
  "credential-is-read-only-for-members": property(
    {},
    () =>
      withOrganization((organization) =>
        Effect.gen(function* () {
          const { hosted, credentialsRead } = organization;
          const first = yield* organization.connect(ana, several);
          const second = yield* organization.connect(ben, several);
          const readBy = <A, E>(work: Effect.Effect<A, E>) =>
            Effect.gen(function* () {
              credentialsRead.length = 0;
              const answer = yield* work;
              return { answer, read: [...credentialsRead].sort() };
            });
          const both = [first.id, second.id].sort();
          expect((yield* readBy(hosted.asksForMore(several))).read).toEqual(both);
          expect(yield* readBy(hosted.checkFailed(first.id, "The service is down."))).toEqual({
            answer: "The service is down.",
            read: [first.id],
          });

          yield* organization.leave(ana);
          expect((yield* readBy(hosted.asksForMore(several))).read).toEqual([second.id]);
          expect(yield* readBy(hosted.checkFailed(first.id, "The service is down."))).toEqual({
            answer: "The check failed.",
            read: [],
          });
          expect((yield* readBy(hosted.checkFailed(second.id, "Down."))).read).toEqual([second.id]);
          expect((yield* readBy(hosted.token({ ...several, accountId: first.id }))).read).toEqual(
            [],
          );
        }),
      ),
    { runs: 1 },
  ),
  "unread-membership-is-unavailable": property(
    {},
    () =>
      withOrganization((organization) =>
        Effect.gen(function* () {
          const { hosted, membersUnreadable } = organization;
          const account = yield* organization.connect(ana, one);
          expect(yield* membersUnreadable.token(one)).toBe("Unavailable");
          expect(yield* membersUnreadable.listed(one)).toBe("Unavailable");
          expect(yield* membersUnreadable.owners(one)).toBe("Unavailable");
          expect(yield* hosted.token(one)).toBe(account.key);
          expect(yield* organization.storedLinks).toEqual([account.key]);
        }),
      ),
    { runs: 1 },
  ),
});
