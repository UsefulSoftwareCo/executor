import { expect } from "@effect/vitest";
import { makeControlledClock, property, tests, type ControlledClock } from "@executor-js/lab";
import { Clock, Effect, Layer, Redacted } from "effect";
import { Digest, SecureRandom } from "effect/crypto";
import { pgliteLayer } from "fumadb-effect/pglite";
import { AppSlug } from "../src/contracts/app-slug.ts";
import { WebhookSourceHost } from "../src/contracts/webhooks.ts";
import {
  AccountId,
  AppCodeId,
  AppId,
  BuildId,
  OwnerId,
  ProviderId,
  VersionId,
  WebhookId,
} from "../src/contracts/shared.ts";
import { createExecutor } from "../src/implementation/create.ts";
import { aesGcmCredentials } from "../src/implementation/credentials.ts";
import { database } from "../src/implementation/database.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { markdownRefusals } from "../src/implementation/markdown.ts";
import { memoryBlobStore } from "../src/implementation/memory-blobs.ts";
import { runtimeAdapter } from "../src/implementation/runtime.ts";
import { makeExecutorStorage } from "../src/implementation/storage.ts";
import { makeWebhooks } from "../src/implementation/webhooks.ts";
import { memoryRepositories } from "../src/testing.ts";
import declarations from "./browser-watchers.verifies.ts";

const app = AppId.make("app_one");
const account = AccountId.make("acc_one");
const owner = OwnerId.make("organization:one");
const version = VersionId.make("dpl_one");
const provider = ProviderId.make("prv_browser");
const definition = {
  name: "Browser profile",
  browser: { url: "https://example.com/", watchers: true },
  auth: { token: { type: "secrets", label: "Browser access", fields: { type: "object" } } },
} as const;
const minute = 60_000;

const layers = () =>
  Layer.mergeAll(pgliteLayer(), SecureRandom.layerWebCrypto, Digest.layerWebCrypto);
const onClock = <A, E, R>(body: (clock: ControlledClock) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const clock = yield* makeControlledClock(60 * minute);
    return yield* body(clock).pipe(Effect.provideService(Clock.Clock, clock.clock));
  });

const seed = Effect.gen(function* () {
  const storage = yield* makeExecutorStorage({ provider: "postgresql" });
  yield* storage.migrate;
  const db = database(storage);
  const credentials = yield* aesGcmCredentials(Redacted.make("0".repeat(64)), globalThis.crypto);
  yield* db.create("providers", { id: provider, definition });
  yield* db.create("accounts", {
    id: account,
    provider,
    owner,
    method: "token",
    label: "test",
    encryptedCredentials: new Uint8Array([1]),
    createdAt: new Date(0),
  });
  yield* db.create("deployments", {
    id: version,
    code: AppCodeId.make("code_one"),
    owner,
    build: BuildId.make("bld_one"),
    requirements: {
      accounts: { site: { scope: "app", cardinality: "many", provider, definition } },
    },
    createdAt: new Date(0),
    sourceCommit: null,
    fileCount: 1,
  });
  yield* db.create("apps", {
    id: app,
    code: AppCodeId.make("code_one"),
    repository: null,
    owner,
    name: "One",
    activeDeployment: version,
    copiedFrom: null,
    createdAt: new Date(0),
    slug: AppSlug.make("one"),
  });
  const watcher = (name: string, leaseUntil: number, status: "active" | "pending" = "active") =>
    Effect.gen(function* () {
      const id = WebhookId.make(`whk_${name}`);
      yield* db.create("webhooks", {
        id,
        app,
        owner,
        actor: null,
        key: `setup-${name}`,
        deployment: version,
        name: "changes",
        sourceAccount: account,
        callbackUrl: "https://executor.example/hook",
        accounts: {},
        status,
        revision: "saved",
        leaseUntil: new Date(leaseUntil),
        failure: null,
        encrypted: yield* credentials.encrypt(
          id,
          Redacted.make({ config: {}, secret: "secret", state: null }),
        ),
        createdAt: new Date(0),
      });
      return id;
    });
  return { storage, db, credentials, watcher };
});

const links = [{ requirement: "site", account }];

const renewals = (
  { storage, credentials }: Effect.Success<typeof seed>,
  invoke: (command: {
    readonly operation: string;
    readonly subscriptionId: string;
  }) => Effect.Effect<unknown, unknown>,
) =>
  Effect.gen(function* () {
    return makeWebhooks(
      storage,
      {
        webhook: (input: { readonly command: Parameters<typeof invoke>[0] }) =>
          invoke(input.command),
      } as unknown as Parameters<typeof makeWebhooks>[1],
      ((_use: unknown, selected: readonly unknown[]) =>
        Effect.succeed(selected.map(() => () => ({})))) as unknown as Parameters<
        typeof makeWebhooks
      >[2],
      credentials,
      yield* hostCrypto,
      undefined,
      { hostApi: () => 1 } as unknown as Parameters<typeof makeWebhooks>[6],
      undefined,
      {
        appLinks: () => Effect.succeed(links),
        removalResolving: () => Effect.succeed(new Set([account])),
      } as unknown as Parameters<typeof makeWebhooks>[8],
    );
  });

const renewed = { executorBrowserWatcher: "v1" };

tests(declarations, {
  backoff: property(
    {},
    () =>
      onClock((clock) =>
        Effect.gen(function* () {
          const seeded = yield* seed;
          const id = yield* seeded.watcher("due", 1);
          yield* seeded.watcher("plain", 0);
          const invoked: string[] = [];
          let failing = true;
          const webhooks = yield* renewals(seeded, (command) => {
            invoked.push(command.subscriptionId);
            return failing ? Effect.fail({ _tag: "HostOperationFailed" }) : Effect.succeed(renewed);
          });
          const pass = (failure: "register" | null, delay: number) =>
            Effect.gen(function* () {
              yield* webhooks.renewWatchers();
              const at = yield* clock.now;
              const row = yield* seeded.db.findFirst("webhooks", {
                where: (b) => b("id", "=", id),
              });
              expect(row).toMatchObject({
                status: "active",
                failure,
                leaseUntil: new Date(at + delay),
              });
              yield* clock.advance(delay);
            });
          yield* pass("register", minute);
          yield* pass("register", 5 * minute);
          yield* pass("register", 5 * minute);
          failing = false;
          yield* pass(null, 5 * minute);
          failing = true;
          yield* pass("register", minute);
          expect(invoked).toEqual([id, id, id, id, id]);
        }),
      ).pipe(Effect.provide(layers())),
    { runs: 1 },
  ),
  batch: property(
    {},
    () =>
      onClock(() =>
        Effect.gen(function* () {
          const seeded = yield* seed;
          const due = yield* Effect.forEach(
            Array.from({ length: 70 }, (_, index) => index),
            (index) => seeded.watcher(String(index).padStart(2, "0"), index + 1),
          );
          yield* seeded.watcher("plain", 0);
          yield* seeded.watcher("pending", 1, "pending");
          yield* seeded.watcher("later", 120 * minute);
          const invoked: string[] = [];
          const webhooks = yield* renewals(seeded, (command) => {
            invoked.push(command.subscriptionId);
            return Effect.succeed(renewed);
          });
          yield* webhooks.renewWatchers();
          expect(invoked.toSorted()).toEqual(due.slice(0, 64));
          yield* webhooks.renewWatchers();
          expect(invoked.toSorted()).toEqual(due);
        }),
      ).pipe(Effect.provide(layers())),
    { runs: 1 },
  ),
  removal: property(
    {},
    () =>
      onClock(() =>
        Effect.gen(function* () {
          const seeded = yield* seed;
          const id = yield* seeded.watcher("due", 1);
          const operations: string[] = [];
          const during: string[] = [];
          const webhooks: Effect.Success<ReturnType<typeof renewals>> = yield* renewals(
            seeded,
            (command) => {
              operations.push(command.operation);
              return command.operation === "webhook-register"
                ? Effect.suspend(() => webhooks.webhooks.remove({ app, subscription: id })).pipe(
                    Effect.match({
                      onFailure: (error) => during.push(error._tag),
                      onSuccess: (removed) => during.push(removed.status),
                    }),
                    Effect.as(renewed),
                  )
                : Effect.succeed(null);
            },
          );
          yield* webhooks.renewWatchers();
          expect(during).toEqual(["WebhookConflict"]);
          expect(yield* webhooks.webhooks.remove({ app, subscription: id })).toMatchObject({
            status: "stopped",
          });
          expect(operations).toEqual(["webhook-register", "webhook-unregister"]);
        }),
      ).pipe(Effect.provide(layers())),
    { runs: 1 },
  ),
  suspended: property(
    {},
    () =>
      onClock((clock) =>
        Effect.gen(function* () {
          const seeded = yield* seed;
          const id = yield* seeded.watcher("due", 1);
          yield* seeded.db.create("webhookSources", {
            id: "whs_one",
            app,
            owner,
            account,
            actor: null,
            accounts: {},
            config: {},
            revision: 1,
            status: "pending",
            failure: null,
            reconciledDeployment: null,
            lease: null,
            leaseUntil: new Date(1),
            createdAt: new Date(0),
            retries: 0,
          });
          let links = 0;
          const executor = yield* createExecutor({
            database: seeded.storage,
            credentials: seeded.credentials,
            git: memoryRepositories(),
            markdown: markdownRefusals,
            blobs: memoryBlobStore(),
            runtime: runtimeAdapter({} as never),
            managedBrowser: { url: "https://browser.example/mcp", secret: "s".repeat(32) },
            hooks: {
              appLinks: () =>
                Effect.sync(() => {
                  links += 1;
                  return [];
                }),
            },
          } as never);
          const saved = Effect.gen(function* () {
            const watcher = yield* seeded.db.findFirst("webhooks", {
              where: (b) => b("id", "=", id),
            });
            const source = yield* seeded.db.findFirst("webhookSources", {
              where: (b) => b("id", "=", "whs_one"),
            });
            return [watcher, source].map((row) => ({
              status: row?.status,
              failure: row?.failure,
              leaseUntil: row?.leaseUntil,
            }));
          });
          const later = new Date((yield* clock.now) + 60 * minute);

          yield* executor[WebhookSourceHost].tick(8, (each) => Effect.succeed(each === owner));
          expect(links).toBe(0);
          expect(yield* saved).toEqual([
            { status: "active", failure: null, leaseUntil: later },
            { status: "pending", failure: null, leaseUntil: later },
          ]);
          expect(yield* executor[WebhookSourceHost].nextWake).toEqual(later);
          yield* clock.advance(60 * minute);
          yield* executor[WebhookSourceHost].tick(8, () => Effect.succeed(false));
          expect(links).toBeGreaterThan(0);
        }),
      ).pipe(Effect.provide(layers())),
    { runs: 1 },
  ),
  tick: property(
    {},
    () =>
      onClock(() =>
        Effect.gen(function* () {
          const seeded = yield* seed;
          yield* seeded.watcher("due", 2);
          yield* seeded.watcher("plain", 0);
          const queued: Effect.Effect<void>[] = [];
          let passes = 0;
          let during: Date | null = null;
          const options = {
            database: seeded.storage,
            credentials: seeded.credentials,
            git: memoryRepositories(),
            markdown: markdownRefusals,
            blobs: memoryBlobStore(),
            runtime: runtimeAdapter({} as never),
            background: (work: Effect.Effect<void>) => Effect.sync(() => queued.push(work) > 0),
            hooks: {
              appLinks: () =>
                Effect.gen(function* () {
                  passes += 1;
                  if (passes > 1) return [];
                  yield* seeded.watcher("next", 4);
                  const before = queued.length;
                  yield* executor[WebhookSourceHost].tick(8);
                  yield* Effect.all(queued.slice(before));
                  during = yield* executor[WebhookSourceHost].nextWake;
                  return [];
                }).pipe(Effect.orDie),
            },
          };
          const unmanaged = yield* createExecutor(options as never);
          const executor: Effect.Success<ReturnType<typeof createExecutor>> = yield* createExecutor(
            {
              ...options,
              managedBrowser: { url: "https://browser.example/mcp", secret: "s".repeat(32) },
            } as never,
          );
          expect(yield* unmanaged[WebhookSourceHost].nextWake).toBeNull();
          expect(yield* executor[WebhookSourceHost].nextWake).toEqual(new Date(2));
          yield* seeded.db.create("browserErasures", {
            id: "acc_removed",
            owner,
            retryAt: new Date(120 * minute),
          });
          expect(yield* executor[WebhookSourceHost].nextWake).toEqual(new Date(2));
          yield* executor[WebhookSourceHost].tick(8);
          expect(passes).toBe(0);
          yield* Effect.all(queued.slice(0, 1));
          expect(passes).toBe(1);
          expect(during).toEqual(new Date(4));
          yield* seeded.db.updateMany("browserErasures", {
            where: (b) => b("id", "=", "acc_removed"),
            set: { retryAt: new Date(3) },
          });
          expect(yield* executor[WebhookSourceHost].nextWake).toEqual(new Date(3));
        }),
      ).pipe(Effect.provide(layers())),
    { runs: 1 },
  ),
});
