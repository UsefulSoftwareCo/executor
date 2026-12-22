import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AccountId, AppId, OwnerId, VersionId, WebhookId } from "../src/contracts/shared.ts";
import { database } from "../src/implementation/database.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { makeWebhooks } from "../src/implementation/webhooks.ts";
import declarations from "./managed-webhooks.verifies.ts";

const apps = [AppId.make("app_one"), AppId.make("app_two")] as const;
const accounts = [AccountId.make("acc_one"), AccountId.make("acc_two")] as const;

const Row = Schema.Struct({
  app: Schema.Literals([0, 1]),
  account: Schema.Literals([0, 1]),
  setup: Schema.Boolean,
  status: Schema.Literals([
    "pending",
    "setup-required",
    "active",
    "stopping",
    "disabled",
    "stopped",
  ]),
});

const unused = (): never => {
  throw new Error("Reading a source's subscriptions uses only storage.");
};

tests(declarations, {
  "live-source-subscriptions": property(
    { rows: Schema.Array(Row).check(Schema.isBetweenLength(0, 16)) },
    ({ rows }) =>
      Effect.gen(function* () {
        const storage = yield* makeExecutorStorage({ provider: "postgresql" });
        yield* storage.migrate;
        const db = database(storage);
        const saved = rows.map((row, index) => ({
          ...row,
          id: WebhookId.make(`whk_${String(index).padStart(2, "0")}`),
        }));
        for (const [index, row] of saved.entries())
          yield* db.create("webhooks", {
            id: row.id,
            app: apps[row.app],
            owner: OwnerId.make("owner"),
            actor: null,
            key: `${row.setup ? "setup" : "own"}-${index}`,
            deployment: VersionId.make("dpl_one"),
            name: "changes",
            sourceAccount: accounts[row.account],
            callbackUrl: "https://executor.example/hook",
            accounts: {},
            status: row.status,
            revision: "1",
            leaseUntil: new Date(0),
            failure: null,
            encrypted: new Uint8Array([1]),
            createdAt: new Date(index),
          });
        const { managedUnlessStopped } = makeWebhooks(
          storage,
          { webhook: unused } as unknown as Parameters<typeof makeWebhooks>[1],
          unused,
          { encrypt: unused, decrypt: unused } as unknown as Parameters<typeof makeWebhooks>[3],
          yield* hostCrypto,
          undefined,
          { read: unused } as unknown as Parameters<typeof makeWebhooks>[6],
        );
        for (const app of [0, 1] as const)
          for (const account of [0, 1] as const)
            expect(
              (yield* managedUnlessStopped({ app: apps[app], account: accounts[account] })).map(
                ({ id, status }) => ({ id, status }),
              ),
            ).toEqual(
              saved
                .filter(
                  (row) =>
                    row.app === app &&
                    row.account === account &&
                    row.setup &&
                    row.status !== "stopped",
                )
                .map(({ id, status }) => ({ id, status })),
            );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto),
        ),
      ),
    {
      runs: 3,
      regressions: {
        "stopped history beside a live subscription": {
          rows: [
            { app: 0, account: 0, setup: true, status: "stopped" },
            { app: 0, account: 0, setup: true, status: "active" },
            { app: 0, account: 1, setup: true, status: "active" },
            { app: 1, account: 0, setup: true, status: "disabled" },
            { app: 0, account: 0, setup: false, status: "active" },
          ],
        },
      },
    },
  ),
});
