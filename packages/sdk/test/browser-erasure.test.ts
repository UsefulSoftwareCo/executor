import { SecureRandom, Digest } from "effect/crypto";
import { expect } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AccountId, OwnerId, ProviderId } from "../src/contracts/shared.ts";
import { makeAccounts } from "../src/implementation/accounts.ts";
import { makeOwners } from "../src/implementation/owners.ts";
import { browserErasures } from "../src/implementation/browser-erasure.ts";
import { aesGcmCredentials } from "../src/implementation/credentials.ts";
import { database } from "../src/implementation/database.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";

import { property, tests } from "@executor-js/lab";
import declarations from "./browser-erasure.verifies.ts";

tests(declarations, {
  commit: property(
    {},
    () =>
      Effect.gen(function* () {
        const storage = yield* makeExecutorStorage({ provider: "postgresql" });
        yield* storage.migrate;
        const db = database(storage);
        const owner = OwnerId.make("organization:one");
        const provider = ProviderId.make("prv_browser");
        const account = AccountId.make("acc_one");
        yield* db.create("providers", {
          id: provider,
          definition: {
            name: "Browser profile",
            browser: {
              startUrl: "https://example.com/",
              origins: [],
              imageOrigins: [],
              realtime: false,
              watchers: false,
            },
            auth: {
              token: { type: "secrets", label: "Browser access", fields: { type: "object" } },
            },
          },
        });
        yield* db.create("accounts", {
          id: account,
          provider,
          owner,
          method: "token",
          label: "test",
          encryptedCredentials: new Uint8Array([1]),
          createdAt: new Date(0),
        });
        const accounts = makeAccounts(
          db,
          yield* aesGcmCredentials(Redacted.make("a".repeat(64)), crypto),
          yield* hostCrypto,
        );
        const remove = accounts.remove({ account, owner });
        const queued = db.findMany("browserErasures", {});
        yield* Effect.flip(db.transaction(remove.pipe(Effect.andThen(Effect.fail("rollback")))));
        expect(yield* queued).toEqual([]);
        expect(yield* db.findMany("accounts", {})).toHaveLength(1);
        yield* remove;
        yield* browserErasures(db, undefined).retry;
        expect(yield* queued).toMatchObject([
          { id: account, owner, site: "Browse https://example.com/ standard", apps: [] },
        ]);
        const owners = makeOwners(db, () => Effect.void);
        yield* owners.check({ owner });
        expect(yield* queued).toMatchObject([{ id: account }]);
        yield* owners.remove({ owner });
        yield* owners.remove({ owner });
        expect(yield* queued).toMatchObject([{ id: owner, owner, site: null, apps: [] }]);
      }).pipe(
        Effect.provide(pgliteLayer()),
        Effect.provide([SecureRandom.layerWebCrypto, Digest.layerWebCrypto]),
      ),
    { runs: 1 },
  ),
});
