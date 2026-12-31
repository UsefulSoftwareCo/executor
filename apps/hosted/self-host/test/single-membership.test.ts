import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { databaseHost } from "../testing/database-host.ts";
import declarations from "./single-membership.verifies.ts";

const withoutIndex = `drop index if exists "member_organizationId_userId_uidx"`;
const withIndex = `create unique index if not exists "member_organizationId_userId_uidx"
  on member ("organizationId", "userId")`;
const secondInvitation = `insert into invitation
  (id, email, role, status, "organizationId", "inviterId", "expiresAt", "createdAt")
  select $1, email, role, 'pending', "organizationId", "inviterId", "expiresAt", "createdAt"
  from invitation where id = $2`;
const secondMembership = `insert into member (id, "organizationId", "userId", role, "createdAt")
  select $1, "organizationId", "userId", $2, "createdAt" from member where id = $3`;

tests(declarations, {
  "one-per-person": property(
    {},
    () =>
      Effect.gen(function* () {
        for (const indexed of [false, true]) {
          const host = yield* databaseHost;
          yield* host.query(indexed ? withIndex : withoutIndex);
          const first = yield* host.invite("ana@example.com");
          const { person, status } = yield* host.register("ana", first);
          expect(status).toBe(200);

          yield* host.query(secondInvitation, ["again", first]);
          const again = yield* host.register("ana", "again");
          expect(again.status, "a member registers from another invitation").toBe(200);
          expect(yield* host.memberships("ana")).toHaveLength(1);

          yield* host.query(`delete from member where "userId" in
          (select id from "user" where email = 'ana@example.com')`);
          for (const id of ["second", "third"]) yield* host.query(secondInvitation, [id, first]);
          const claims = yield* Effect.forEach(
            ["second", "third", "second", "third"],
            (invitationId) => person("/organization/accept-invitation", { invitationId }),
            { concurrency: "unbounded" },
          );
          expect(claims.filter((claim) => claim.status >= 500)).toEqual([]);
          expect(claims.some((claim) => claim.status === 200)).toBe(true);
          expect(yield* host.memberships("ana")).toHaveLength(1);

          yield* host.query(secondInvitation, ["later", first]);
          const later = yield* person("/organization/accept-invitation", { invitationId: "later" });
          expect(later.status).toBe(200);
          expect(yield* host.memberships("ana")).toHaveLength(1);

          const removed = yield* host.owner("/organization/remove-member", {
            memberIdOrEmail: "ana@example.com",
            organizationId: host.team,
          });
          expect(removed.status).toBe(200);
          expect(yield* host.memberships("ana")).toEqual([]);
          expect((yield* host.memberships("owner")).map(({ role }) => role)).toEqual(["owner"]);
        }
      }),
    { runs: 1 },
  ),
  "removal-ends-every-membership": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* databaseHost;
        yield* host.register("ana", yield* host.invite("ana@example.com"));
        yield* host.query(withoutIndex);
        const [held] = yield* host.memberships("ana");
        yield* host.query(secondMembership, ["other", "admin", held?.id]);
        const removed = yield* host.owner("/organization/remove-member", {
          memberIdOrEmail: held?.id,
          organizationId: host.team,
        });
        expect(removed.status).toBe(200);
        expect(yield* host.memberships("ana")).toEqual([]);
      }),
    { runs: 1 },
  ),
});
