import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, FileSystem, Option, Schema } from "effect";
import { appLink, parseAppLink } from "../src/contracts/installed-apps.ts";
import {
  AccountPreferences,
  accountKey,
  type HostedServer,
  ServersFile,
  serversForSave,
  signInTarget,
  storedAccounts,
} from "../src/contracts/servers.ts";
import { makeInstalledStore } from "../src/implementation/installed-store.ts";
import { accountMenuPage, chooseInstallAccount, promptPage } from "../src/implementation/pages.ts";
import declarations from "./hosted-identity.verifies.ts";

const origin = "https://example.test";
const app = "app_notes";
const firstPartition = "a40ac420-a621-4be3-893b-1b3a7338c285";
const secondPartition = "3dc0b612-efe1-4f55-917e-106ff70c043e";

tests(declarations, {
  "isolate-accounts": property(
    {
      kind: Schema.Literals(["cloud", "self-host"]),
      organizationId: Schema.String.check(Schema.isPattern(/^[a-z0-9_-]{1,128}$/u)),
      existing: Schema.Boolean,
    },
    ({ kind, organizationId, existing }) =>
      Effect.gen(function* () {
        const serverId = `${kind}-one`;
        const first = {
          serverId,
          kind,
          origin,
          organizationId,
          organizationSlug: "team",
          label: "Team",
          account: { id: "one", email: "one@example.test" },
          partition: firstPartition,
          state: "sign-in-again",
          sealedRefreshToken: null,
          endpoints: {
            resource: origin,
            api: origin,
            token: origin,
            revocation: null,
            clientId: "one",
          },
        } as const;
        const [saved] = storedAccounts(
          yield* Schema.decodeUnknownEffect(ServersFile)(
            existing
              ? { version: 2, accounts: [first] }
              : { version: 3, accounts: [{ ...first, keyScope: "account" }] },
          ),
        );
        if (saved === undefined) return yield* Effect.die("Missing first account");
        const one = accountKey(saved);
        if (existing) {
          expect(one).toBe(`${serverId}.${organizationId}`);
          expect(serversForSave([saved])).toEqual({ version: 2, accounts: [first] });
        }
        const alice = { serverId, organizationId, userId: "one" };
        const bob = { ...alice, userId: "two" };
        expect(signInTarget([saved], bob, undefined)).toBe("new");
        const added: HostedServer = {
          ...first,
          keyScope: "account",
          partition: secondPartition,
          state: "signed-in",
          account: { id: bob.userId, email: "two@example.test" },
        };
        const two = accountKey(added);
        expect(two).not.toBe(one);
        const accounts = [added, saved];
        const file = serversForSave(accounts);
        expect(file.version).toBe(3);
        const persisted = yield* Schema.encodeEffect(Schema.fromJsonString(ServersFile))(file);
        const restored = storedAccounts(
          yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ServersFile))(persisted),
        );
        expect(restored.map(accountKey)).toEqual([two, one]);
        expect(
          Schema.is(ServersFile)({
            ...file,
            accounts: [saved, { ...added, partition: firstPartition }],
          }),
        ).toBe(false);
        expect(
          Schema.is(ServersFile)({
            ...file,
            accounts: [saved, { ...added, account: first.account }],
          }),
        ).toBe(false);
        expect(signInTarget(restored, alice, undefined)).toEqual(saved);
        expect(signInTarget(restored, bob, undefined)).toEqual(added);
        expect(signInTarget(restored, { ...bob, serverId: `${kind}-two` }, undefined)).toBe("new");
        expect(signInTarget(restored, { ...bob, organizationId: "OTHER" }, undefined)).toBe("new");
        expect(signInTarget(restored, bob, { ...alice, key: one })).toBe("refused");
        expect(signInTarget(restored, alice, { ...alice, key: one })).toEqual(saved);
        expect(signInTarget([added], alice, { ...alice, key: one })).toBe("refused");
        const menu = restored.map((record) => ({
          id: accountKey(record),
          organizationId,
          kind,
          host: "example.test",
          team: record.label,
          email: record.account.email,
          state: record.state,
        }));
        const current = menu[0];
        if (current === undefined) return yield* Effect.die("Missing menu account");
        const page = decodeURIComponent(
          accountMenuPage({
            view: "accounts",
            current,
            accounts: menu,
            local: false,
            settings: true,
          }),
        );
        for (const account of menu) {
          const row = page.split(`data-account="${account.id}"`)[1]?.split("</div>")[0];
          expect(row).toContain(account.email);
        }

        const other = { ...current, id: "other", organizationId: "OTHER" };
        for (const choice of [one, two, other.id, null]) {
          const selected = yield* chooseInstallAccount(
            [...menu, other],
            organizationId,
            "Notes",
            current.host,
            (prompt) => {
              const html = decodeURIComponent(promptPage(prompt));
              for (const { id, email } of menu) {
                expect(html).toContain(`value="${id}"`);
                expect(html).toContain(email);
              }
              expect(html).not.toContain('value="other"');
              return Effect.succeed(choice);
            },
          );
          expect(selected).toEqual(menu.find((account) => account.id === choice) ?? null);
        }
        const unexpected = () => Effect.die("No ambiguity");
        expect(
          yield* chooseInstallAccount([current], organizationId, "Notes", current.host, unexpected),
        ).toEqual(current);
        expect(
          yield* chooseInstallAccount([other], organizationId, "Notes", current.host, unexpected),
        ).toBeUndefined();

        const fs = yield* FileSystem.FileSystem;
        const directory = yield* fs.makeTempDirectoryScoped();
        const store = yield* makeInstalledStore(directory);
        for (const record of restored) {
          const server = accountKey(record);
          expect(
            Schema.is(AccountPreferences)({ version: 1, local: false, lastUsed: server }),
          ).toBe(true);
          expect(parseAppLink(`${appLink(server, app)}/notes/1?view=full`)).toEqual({
            server,
            app,
            path: "/notes/1?view=full",
          });
          yield* store.update(server, app, () =>
            Option.some({
              server,
              app,
              installation: record.partition,
              origin,
              name: "Notes",
              revision: 1,
              icon: "",
              launcher: null,
              installedAt: "2026-01-01",
              permissions: { camera: server === one ? "granted" : "denied" },
            }),
          );
        }
        const reopened = yield* makeInstalledStore(directory);
        expect(Option.getOrThrow(yield* reopened.get(one, app)).permissions.camera).toBe("granted");
        expect(Option.getOrThrow(yield* reopened.get(two, app)).permissions.camera).toBe("denied");
        yield* reopened.update(one, app, () => Option.none());
        expect(yield* reopened.servers).toEqual([two]);
      }).pipe(Effect.provide(NodeServices.layer)),
    { runs: 12 },
  ),
});
