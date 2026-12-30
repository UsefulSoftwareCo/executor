import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import type { UiUnauthorized } from "apps/ui/contracts";
import { Principal } from "../src/contracts/auth.ts";
import { OrganizationId } from "../src/contracts/organization.ts";
import { hostedAppSessions } from "../src/implementation/app-sessions.ts";
import type { ImpersonationPolicy } from "../src/implementation/impersonation-policy.ts";
import { startAuthHost } from "../testing/auth-host.ts";
import declarations from "./operator-sessions.verifies.ts";

const appAccess = (
  host: Effect.Success<ReturnType<typeof startAuthHost>>,
  policy: ImpersonationPolicy,
  session: string,
) =>
  hostedAppSessions(host.context, globalThis.crypto, policy)
    .access(Principal.fields.sessionId.make(session), Principal.fields.userId.make(host.owner.id), {
      organization: OrganizationId.make(host.team),
    })
    .pipe(
      Effect.as("allowed"),
      Effect.catch((error) => Effect.succeed<string>(error._tag)),
    );
const refused: UiUnauthorized["_tag"] = "UiUnauthorized";

tests(declarations, {
  "follow-the-operator-role": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* startAuthHost("operators");
        const { owner, admin } = host;
        const live = () =>
          (host.tables["session"] ?? []).filter((row) => row["impersonatedBy"] === admin.id);

        const visit = yield* Effect.promise(host.impersonate);
        expect(visit.status).toBe(200);
        expect(yield* Effect.promise(visit.viewer)).toBe(owner.id);
        const back = yield* Effect.promise(() =>
          visit.send("POST", "/admin/stop-impersonating", {}),
        );
        expect(back.status).toBe(200);
        expect(yield* Effect.promise(visit.viewer)).toBe(admin.id);

        for (const lost of [{ role: "user" }, { role: null }, { role: "admin", banned: true }]) {
          yield* Effect.promise(() => host.setUser(admin.id, { role: "admin", banned: false }));
          const before = yield* Effect.promise(host.impersonate);
          const other = yield* Effect.promise(host.impersonate);
          expect(yield* Effect.promise(before.viewer)).toBe(owner.id);
          const session = String(live()[0]?.["id"]);
          expect(yield* appAccess(host, "operators", session)).toBe("allowed");

          yield* Effect.promise(() => host.setUser(admin.id, lost));
          expect(yield* appAccess(host, "operators", session)).toBe(refused);
          expect(yield* Effect.promise(before.viewer)).toBeNull();
          const listed = yield* Effect.promise(() => other.send("GET", "/organization/list"));
          expect(listed.status).toBe(401);
          expect(live()).toEqual([]);
          const again = yield* Effect.promise(() =>
            admin.send("POST", "/admin/impersonate-user", { userId: owner.id }),
          );
          expect(again.status).toBe(403);
          expect(live()).toEqual([]);
        }

        yield* Effect.promise(() => host.setUser(admin.id, { role: "admin", banned: false }));
        const second = yield* Effect.promise(() => host.person("second"));
        yield* Effect.promise(() => host.setUser(second.id, { role: "admin" }));
        yield* Effect.promise(host.impersonate);
        expect(live()).toHaveLength(1);
        const demoted = yield* Effect.promise(() =>
          second.send("POST", "/admin/set-role", { userId: admin.id, role: "user" }),
        );
        expect(demoted.status).toBe(200);
        expect(live()).toEqual([]);
        expect(yield* Effect.promise(owner.viewer)).toBe(owner.id);
      }),
    { runs: 1 },
  ),
  "are-read-only": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* startAuthHost("operators");
        const visit = yield* Effect.promise(host.impersonate);
        const key = { name: "token", metadata: { organization: host.team } };
        const invite = {
          email: "someone@example.com",
          role: "admin",
          organizationId: host.team,
        };
        for (const [path, body] of [
          ["/api-key/create", key],
          ["/organization/invite-member", invite],
          ["/oauth2/consent", { accept: true, oauth_query: "client_id=agent" }],
          ["/device/decide", { accept: true, user_code: "BCDF-GHJK" }],
          [
            "/change-password",
            { currentPassword: "password-123456", newPassword: "new-123456789" },
          ],
          ["/change-email", { newEmail: "other@example.com" }],
          ["/link-social", { provider: "github" }],
        ] as const) {
          const response = yield* Effect.promise(() => visit.send("POST", path, body));
          expect(response.status, path).toBe(403);
          expect(yield* Effect.promise(() => response.json()), path).toMatchObject({
            code: "IMPERSONATION_RESTRICTED",
          });
        }
        const authorize = yield* Effect.promise(() =>
          visit.send("GET", "/oauth2/authorize?client_id=agent&response_type=code"),
        );
        expect(authorize.status).toBe(403);
        expect(host.tables["apikey"]).toEqual([]);
        expect(host.tables["invitation"]).toEqual([]);
        const listed = yield* Effect.promise(() => visit.send("GET", "/organization/list"));
        expect(listed.status).toBe(200);

        for (const [path, body] of [
          ["/api-key/create", key],
          ["/organization/invite-member", invite],
        ] as const) {
          const response = yield* Effect.promise(() => host.owner.send("POST", path, body));
          expect(response.status, path).toBe(200);
        }
      }),
    { runs: 1 },
  ),
  "are-off-on-self-host": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* startAuthHost("operators");
        const { owner, admin } = host;
        const before = yield* Effect.promise(host.impersonate);
        expect(yield* Effect.promise(before.viewer)).toBe(owner.id);
        const session = String(
          host.tables["session"]?.find((row) => row["impersonatedBy"] === admin.id)?.["id"],
        );
        host.becomeSelfHost();
        expect(yield* appAccess(host, "off", session)).toBe(refused);
        expect(yield* Effect.promise(before.viewer)).toBeNull();
        const membership = yield* Effect.promise(() => host.join(admin.id, "admin"));
        expect(membership).not.toBeNull();
        expect((yield* Effect.promise(host.impersonate)).status).toBe(404);
        for (const [path, body] of [
          ["/admin/set-role", { userId: admin.id, role: "admin" }],
          ["/admin/set-user-password", { userId: owner.id, newPassword: "new-123456789" }],
          ["/admin/update-user", { userId: owner.id, data: { name: "New name" } }],
        ] as const) {
          const response = yield* Effect.promise(() => admin.send("POST", path, body));
          expect(response.status, path).toBe(404);
        }
        const users = yield* Effect.promise(() => admin.send("GET", "/admin/list-users"));
        expect(users.status).toBe(404);

        const member = yield* Effect.promise(() => host.person("member"));
        yield* Effect.promise(() => host.join(member.id, "member"));
        const key = { name: "token", metadata: { organization: host.team } };
        for (const someone of [owner, member]) {
          expect(yield* Effect.promise(someone.viewer)).toBe(someone.id);
          const made = yield* Effect.promise(() => someone.send("POST", "/api-key/create", key));
          expect(made.status).toBe(200);
        }
      }),
    { runs: 1 },
  ),
  "need-a-readable-operator": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* startAuthHost("operators");
        const visit = yield* Effect.promise(host.impersonate);
        const session = String(
          host.tables["session"]?.find((row) => row["impersonatedBy"] === host.admin.id)?.["id"],
        );
        host.breakReadsOf(host.admin.id);
        expect(yield* Effect.promise(visit.viewer)).toBe(500);
        const listed = yield* Effect.promise(() => visit.send("GET", "/organization/list"));
        expect(listed.status).toBe(401);
        expect(yield* appAccess(host, "operators", session)).toBe("UiFailed");
        expect(yield* Effect.promise(host.owner.viewer)).toBe(host.owner.id);
        host.breakReadsOf(undefined);
        expect(yield* Effect.promise(visit.viewer)).toBe(host.owner.id);
      }),
    { runs: 1 },
  ),
});
