import { expect } from "@effect/vitest";
import { emptyDatabase, makeControlledClock, property, tests } from "@executor-js/lab";
import { Clock, Effect, Layer, Schema } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { AppSlug } from "../src/contracts/app-slug.ts";
import { AccountId, AppCodeId, AppId, OwnerId } from "../src/contracts/shared.ts";
import { database } from "../src/implementation/database.ts";
import { makeEvents } from "../src/implementation/events.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { makeWebhookSources } from "../src/implementation/webhook-sources.ts";
import declarations from "./quiet-checks.verifies.ts";

const start = 1_000 * 3_600_000;
const owner = OwnerId.make("owner");
const Offset = Schema.Literals([-1_000, 0, 1_000]);
const Source = Schema.Struct({
  status: Schema.Literals(["pending", "failed", "ready"]),
  leased: Schema.Boolean,
  until: Offset,
  suspended: Schema.Boolean,
});
const Subscription = Schema.Struct({
  status: Schema.Literals(["active", "stopped"]),
  expires: Offset,
});

tests(declarations, {
  "a-look-sees-what-a-pass-would-take": property(
    { source: Source, subscription: Subscription },
    ({ source, subscription }) =>
      Effect.gen(function* () {
        const clock = yield* makeControlledClock(start);
        yield* Effect.gen(function* () {
          const storage = yield* makeExecutorStorage({ provider: "postgresql" });
          yield* storage.migrate;
          const db = database(storage);
          const app = AppId.make("app_one");
          yield* db.create("apps", {
            id: app,
            code: AppCodeId.make("code_one"),
            repository: null,
            owner,
            name: "One",
            activeDeployment: null,
            copiedFrom: null,
            createdAt: new Date(0),
            slug: AppSlug.make("one"),
          });
          yield* db.create("webhookSources", {
            id: app,
            app,
            owner,
            account: AccountId.make("acc_one"),
            actor: null,
            accounts: {},
            config: {},
            revision: 1,
            status: source.status,
            failure: source.status === "failed" ? "registration" : null,
            reconciledDeployment: null,
            lease: source.leased ? "lease" : null,
            leaseUntil: new Date(start + source.until),
            createdAt: new Date(0),
            retries: 0,
          });
          yield* db.create("eventSubscriptions", {
            id: `evs_${"0".repeat(32)}`,
            owner,
            app,
            event: "changed",
            name: "One",
            arguments: {},
            callbackUrl: "https://listener.test/",
            principal: "principal",
            subject: "subject",
            status: subscription.status,
            stopped: subscription.status === "stopped" ? "unsubscribed" : null,
            expiresAt: new Date(start + subscription.expires),
            verifiedAt: new Date(0),
            revision: "one",
            encrypted: new Uint8Array(),
            createdAt: new Date(0),
          });
          let asked = false;
          let held = source.suspended;
          const suspended = () =>
            Effect.sync(() => {
              asked = true;
              return held;
            });
          const sources = makeWebhookSources(db, yield* hostCrypto, undefined, {
            managedUnlessStopped: () => Effect.succeed([]),
          } as unknown as Parameters<typeof makeWebhookSources>[3]);
          const due = sources.due(suspended);
          const takes = Effect.gen(function* () {
            asked = false;
            yield* sources.tick(4, suspended);
            return asked;
          });
          const events = makeEvents({
            db,
            credentials: {} as Parameters<typeof makeEvents>[0]["credentials"],
            options: {} as NonNullable<Parameters<typeof makeEvents>[0]["options"]>,
            background: undefined,
          });
          const active = Effect.map(
            db.findFirst("eventSubscriptions", { where: (b) => b("status", "=", "active") }),
            (row) => row !== null,
          );

          if (held) {
            yield* takes;
            expect(yield* due, "put off").toBe(false);
            held = false;
          }
          expect(yield* due).toBe(yield* takes);

          const lapsed = yield* events.lapsed;
          const before = yield* active;
          yield* events.deliver({ maxDeliveries: 4 });
          expect(lapsed).toBe(before && !(yield* active));
          expect(yield* events.lapsed).toBe(false);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(emptyDatabase(), Digest.layerWebCrypto, SecureRandom.layerWebCrypto),
          ),
          Effect.provideService(Clock.Clock, clock.clock),
        );
      }),
    {
      runs: 3,
      regressions: {
        "a retry is due and a subscription has run out": {
          source: { status: "failed", leased: false, until: 0, suspended: false },
          subscription: { status: "active", expires: 0 },
        },
        "a setup whose holder stopped": {
          source: { status: "pending", leased: true, until: -1_000, suspended: false },
          subscription: { status: "active", expires: 1_000 },
        },
        "a new source whose owner was suspended and is back": {
          source: { status: "pending", leased: false, until: 0, suspended: true },
          subscription: { status: "stopped", expires: -1_000 },
        },
      },
    },
  ),
});
