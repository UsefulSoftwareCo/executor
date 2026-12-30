import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { Clock, Effect, Schema } from "effect";
import { CloudUnavailable, SignedOut, type Session } from "../src/contracts/cloud.ts";
import {
  approvalPage,
  appDestination,
  makeIdentities,
  notificationDestination,
} from "../src/implementation/identities.ts";
import declarations from "./identities.verifies.ts";

tests(declarations, {
  "grant-isolation": property(
    { suffix: Schema.String.check(Schema.isPattern(/^[a-z0-9]{8}$/u)) },
    ({ suffix }) =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const token = (id: string): Session => ({
          clientId: "phone",
          accessToken: id,
          refreshToken: id,
          expiresAt: now + 600_000,
        });
        const org = OrganizationId.make("shared");
        const first = {
          userId: "one",
          organization: org,
          slug: "shared",
          email: "one@example.com",
        };
        const second = { ...first, userId: suffix, email: "two@example.com" };
        const other = { ...first, organization: OrganizationId.make("other"), slug: "other" };
        const keychain = new Map([
          ["executor.session", JSON.stringify({ ...token("one"), expiresAt: 0 })],
        ]);
        let serial = 0;
        let offline = true;
        let failIndexWrite = false;
        const refreshed: string[] = [];
        const revoked: string[] = [];
        const install = () =>
          makeIdentities({
            read: async (key) => keychain.get(key) ?? null,
            write: async (key, value) => {
              if (failIndexWrite && key === "executor.session")
                throw new Error("Keychain unavailable");
              keychain.set(key, value);
            },
            remove: async (key) => {
              keychain.delete(key);
            },
            newId: () => String(++serial),
            refresh: (session) =>
              Effect.sync(() => {
                refreshed.push(session.refreshToken);
                return token(session.refreshToken + "-rotated");
              }),
            context: (session) =>
              offline || session.accessToken === "offline"
                ? Effect.fail(new CloudUnavailable())
                : Effect.succeed(
                    session.accessToken === "other"
                      ? other
                      : session.accessToken.startsWith("one")
                        ? first
                        : second,
                  ),
            revoke: (session) =>
              Effect.sync(() => {
                revoked.push(session.accessToken);
              }),
          });
        const phone = install();
        const alice = { ...first, id: "1" };
        expect(yield* Effect.flip(phone.restore)).toBeInstanceOf(CloudUnavailable);
        expect(keychain.get("executor.session")).toBe(JSON.stringify(token("one-rotated")));
        offline = false;
        expect(yield* phone.restore).toEqual({ active: alice, identities: [alice] });
        expect(refreshed).toEqual(["one"]);
        yield* Effect.flip(phone.add(token("offline")));
        expect((yield* install().restore).active).toEqual(alice);

        const bob = { ...second, id: "2" };
        expect((yield* phone.add(token("two"))).active).toEqual(bob);
        expect((yield* install().restore).active).toEqual(bob);
        expect(yield* Effect.flip(phone.session(alice.id))).toBeInstanceOf(SignedOut);
        expect((yield* phone.forget(alice.id)).identities).toEqual([alice, bob]);
        expect(appDestination(bob, alice.id, "notes")).toBeNull();
        expect(appDestination(bob, undefined, "notes")).toBeNull();
        expect(appDestination(bob, bob.id, "notes")).toEqual({ app: "notes", grant: bob.id });
        const approval = new URL(approvalPage(bob, "run/1"));
        expect(approval.pathname).toBe("/org/shared/approvals/run%2F1");
        expect(approval.searchParams.get("expectedUserId")).toBe(second.userId);
        expect(approval.searchParams.get("expectedOrganization")).toBe(org);
        const tap = { kind: "app", userId: second.userId, organization: org, app: "notes" };
        expect(notificationDestination(bob, tap)).toEqual({
          kind: "app",
          params: { app: "notes", grant: bob.id },
        });
        expect(notificationDestination(alice, tap)).toBeNull();
        expect(notificationDestination(bob, { ...tap, app: ".." })).toBeNull();
        expect(
          notificationDestination(bob, { ...tap, kind: "approval", run: "../other" }),
        ).toBeNull();
        expect(notificationDestination(alice, { ...tap, kind: "approval", run: "r" })).toBeNull();
        expect(notificationDestination(bob, { ...tap, organization: "other" })).toBeNull();
        expect(notificationDestination(bob, { ...tap, userId: undefined })).toBeNull();
        expect(notificationDestination(bob, { ...tap, kind: "approval", run: "r" })).toEqual({
          kind: "approval",
          url: approvalPage(bob, "r"),
        });

        const third = yield* phone.add(token("other"));
        expect(third.identities).toHaveLength(3);
        expect((yield* phone.select(alice.id)).active).toEqual(alice);
        expect((yield* phone.session(alice.id)).accessToken).toBe("one-rotated");
        const replacement = yield* phone.add(token("one-new"));
        expect(revoked).toEqual(["one-rotated"]);
        expect(replacement.identities).toHaveLength(3);
        expect(replacement.active?.id).not.toBe(alice.id);
        expect((yield* phone.forget(alice.id)).active).toEqual(replacement.active);
        expect(yield* Effect.flip(phone.session(alice.id))).toBeInstanceOf(SignedOut);

        yield* phone.select(bob.id);
        keychain.set(`executor.grant.${bob.id}`, JSON.stringify({ ...token("two"), expiresAt: 0 }));
        const sessions = yield* Effect.all([phone.session(bob.id), phone.session(bob.id)], {
          concurrency: "unbounded",
        });
        expect(sessions.map((s) => s.accessToken)).toEqual(["two-rotated", "two-rotated"]);
        expect(refreshed).toEqual(["one", "two"]);
        const remaining = yield* phone.signOut(bob.id);
        expect(revoked).toContain("two-rotated");
        expect(remaining.active).toBeNull();
        expect(remaining.identities).toHaveLength(2);
        expect((yield* install().restore).active).toBeNull();
        expect(yield* Effect.flip(phone.session(bob.id))).toBeInstanceOf(SignedOut);
        expect((yield* phone.select("4")).active?.email).toBe(first.email);
        const stillActive = yield* phone.signOut("3");
        expect(stillActive.active).toEqual(replacement.active);
        expect(stillActive.identities).toEqual([replacement.active]);
        expect(revoked).toEqual(["one-rotated", "two-rotated", "other"]);
        expect((yield* phone.session("4")).accessToken).toBe("one-new");
        const beforeWriteFailure = new Map(keychain);
        failIndexWrite = true;
        expect((yield* Effect.flip(phone.add(token("two"))))._tag).toBe("StorageFailure");
        failIndexWrite = false;
        expect(keychain).toEqual(beforeWriteFailure);
        expect((yield* install().restore).active).toEqual(replacement.active);
        keychain.set("executor.grant.4", JSON.stringify(token("two")));
        expect((yield* install().restore).active).toBeNull();
        keychain.set("executor.session", "broken");
        expect((yield* Effect.flip(phone.restore))._tag).toBe("StorageFailure");
      }),
    { runs: 8 },
  ),
});
