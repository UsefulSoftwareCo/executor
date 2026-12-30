import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Layer } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AppSlug } from "../src/contracts/app-slug.ts";
import { AccountId, AppCodeId, AppId, OwnerId } from "../src/contracts/shared.ts";
import { database } from "../src/implementation/database.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { makeWebhookSources } from "../src/implementation/webhook-sources.ts";
import declarations from "./webhook-source-suspension.verifies.ts";

const hour = 3_600_000;
const held = OwnerId.make("held");
const live = OwnerId.make("live");
const limit = 2;

tests(declarations, {
  "left-alone-while-suspended": property(
    {},
    () =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(hour);
        yield* Effect.gen(function* () {
          const storage = yield* makeExecutorStorage({ provider: "postgresql" });
          yield* storage.migrate;
          const db = database(storage);
          const source = (
            owner: OwnerId,
            index: number,
            queuedAt: number,
            status: "pending" | "failed" = "pending",
          ) =>
            Effect.gen(function* () {
              const app = AppId.make(`app_${owner}_${index}`);
              yield* db.create("apps", {
                id: app,
                code: AppCodeId.make(`code_${owner}_${index}`),
                repository: null,
                owner,
                name: `${owner} ${index}`,
                activeDeployment: null,
                copiedFrom: null,
                createdAt: new Date(0),
                slug: AppSlug.make(`${owner}-${index}`),
              });
              yield* db.create("webhookSources", {
                id: app,
                app,
                owner,
                account: AccountId.make(`acc_${owner}_${index}`),
                actor: null,
                accounts: {},
                config: {},
                revision: 1,
                status,
                failure: status === "failed" ? "registration" : null,
                reconciledDeployment: null,
                lease: null,
                leaseUntil: new Date(queuedAt),
                createdAt: new Date(0),
                retries: 0,
              });
            });
          yield* source(held, 1, 1);
          yield* source(held, 2, 2);
          yield* source(live, 1, 3);
          yield* source(live, 2, 4, "failed");
          const reached: Array<string> = [];
          const sources = makeWebhookSources(db, yield* hostCrypto, undefined, {
            managedUnlessStopped: ({ app }: { readonly app: AppId }) =>
              Effect.sync(() => {
                reached.push(app);
                return [];
              }),
          } as unknown as Parameters<typeof makeWebhookSources>[3]);
          let suspended = true;
          const sweep = Effect.gen(function* () {
            reached.length = 0;
            const more = yield* sources.tick(limit, (owner) =>
              Effect.succeed(suspended && owner === held),
            );
            return { more, reached: reached.toSorted() };
          });
          const untouched = Effect.map(
            db.findMany("webhookSources", { where: (b) => b("owner", "=", held) }),
            (rows) => rows.map(({ status, lease, revision }) => ({ status, lease, revision })),
          );
          const waiting = { status: "pending", lease: null, revision: 1 };

          expect(yield* sweep).toEqual({ more: false, reached: ["app_live_2"] });
          expect(yield* sweep).toEqual({ more: true, reached: ["app_live_1"] });
          expect(yield* sweep).toEqual({ more: false, reached: [] });
          expect(yield* untouched).toEqual([waiting, waiting]);
          suspended = false;
          expect(yield* sweep).toEqual({ more: true, reached: ["app_held_1", "app_held_2"] });
        }).pipe(
          Effect.provide(
            Layer.mergeAll(pgliteLayer(), Digest.layerWebCrypto, SecureRandom.layerWebCrypto),
          ),
          Effect.provideService(Clock.Clock, clock.clock),
        );
      }),
    { runs: 1 },
  ),
});
