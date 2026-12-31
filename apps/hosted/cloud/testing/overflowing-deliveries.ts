import { DatabaseSync } from "node:sqlite";
import { RpcCallError } from "alchemy/Rpc";
import type { SqlStorage } from "@cloudflare/workers-types";
import {
  aesGcmCredentials,
  RuntimeProtocolFailed,
  type WebhookId,
  WebhookFailed,
  webhookCallback,
} from "@executor-js/sdk/core";
import { makeControlledClock } from "@executor-js/lab";
import { Clock, Context, Effect, Redacted } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { DeliveryNotReceived } from "../../../../packages/sdk/src/implementation/webhooks.ts";
import {
  defaultWebhookOverflowLimits,
  type DeliveryName,
  type DeliveryToSave,
  replayOutcomeHeader,
  type ReplayOutcome,
  savedDeliveriesPath,
  type WebhookOverflowLimits,
} from "../src/contracts/webhook-overflow.ts";
import {
  replayOutcome,
  webhookOverflowObject,
} from "../src/implementation/webhook-overflow-object.ts";
import { webhookOverflowStore } from "../src/implementation/webhook-overflow-store.ts";
import { replayedDelivery, savingOverflow } from "../src/implementation/webhook-overflow.ts";
import { FirstTryRefused, notStarted } from "../src/implementation/webhook-retry.ts";
import { fullQueue } from "./turned-away-deliveries.ts";

export const overflowLimits = defaultWebhookOverflowLimits;
export const [app, other] = ["1", "2"].map((n) => `00000000-0000-4000-8000-00000000000${n}`) as [
  string,
  string,
];
export const savedDeliveriesUrl = (subscription: string) =>
  `https://api.internal${savedDeliveriesPath}/app_${app}/whk_${subscription}`;
export const callback = (subscription: string) =>
  `https://executor.test/api/webhooks/app_${app}/whk_${subscription}?a=1`;

const sqlite = (database: DatabaseSync, counting: { failsAt: number }) => ({
  sql: {
    exec: (query: string, ...values: ReadonlyArray<never>) => {
      if (query.startsWith("INSERT INTO counts") && (counting.failsAt -= 1) === 0)
        throw new Error("The counts could not be written");
      const statement = database.prepare(query);
      const rows = /^\s*(SELECT|(DELETE|UPDATE) .* RETURNING)/su.test(query)
        ? statement.all(...values)
        : (statement.run(...values), []);
      return {
        toArray: () => rows,
        one: () => {
          if (rows.length !== 1) throw new Error("Expected one row");
          return rows[0];
        },
      };
    },
  } as unknown as Pick<SqlStorage, "exec">,
  transactionSync: <A>(work: () => A) => {
    database.exec("BEGIN");
    try {
      const value = work();
      database.exec("COMMIT");
      return value;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  },
});

type Answer = "refused" | "unclear" | number;

export const overflowingApp = (
  respond: (call: {
    readonly nth: number;
    readonly at: number;
    readonly url: string;
    readonly letWaitingExpire: () => void;
  }) => Answer,
  custom: Partial<WebhookOverflowLimits> = {},
  saving: "works" | "refuses" | "loses" = "works",
  replayTakesMs: (nth: number) => number = () => 0,
) =>
  Effect.gen(function* () {
    const limits = { ...overflowLimits, ...custom };
    const clock = yield* makeControlledClock(yield* Clock.currentTimeMillis);
    const calls: Array<{
      readonly at: number;
      readonly body: string;
      readonly headers: Readonly<Record<string, string>>;
      readonly url: string;
    }> = [];
    const running = { now: 0, most: 0 };
    const executor = {
      webhooks: {
        deliver: (input: {
          readonly request: {
            readonly url: string;
            readonly body: string;
            readonly headers: Readonly<Record<string, string>>;
          };
        }) =>
          Effect.gen(function* () {
            const at = yield* Clock.currentTimeMillis;
            const answer = respond({
              nth: calls.length,
              at,
              url: input.request.url,
              letWaitingExpire,
            });
            calls.push({ at, ...input.request });
            if (answer === "refused")
              return yield* notStarted(
                new RpcCallError({
                  method: "run",
                  cause: Object.assign(new Error(fullQueue.message), fullQueue),
                }),
              );
            if (answer === "unclear")
              return yield* new RuntimeProtocolFailed({ reason: "overloaded" });
            return { status: answer, headers: {}, body: "" };
          }).pipe(
            Effect.tapError((error) =>
              error._tag === "RuntimeProtocolFailed" && error.notSent === true
                ? Effect.map(DeliveryNotReceived, (notReceived) => notReceived())
                : Effect.void,
            ),
            Effect.mapError(() => new WebhookFailed({ reason: "delivery" })),
          ),
      },
    };
    const credentials = yield* aesGcmCredentials(Redacted.make("ab".repeat(32)), crypto);
    const database = new DatabaseSync(":memory:");
    const alarm: { at: number | null; erased: number } = { at: null, erased: 0 };
    const letWaitingExpire = () =>
      void database
        .prepare("UPDATE deliveries SET saved_at = saved_at - ? WHERE sent_at IS NULL")
        .run(limits.keepMs);
    const tables = () =>
      database.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all()
        .length;
    const context = Context.make(Clock.Clock, clock.clock);
    const replies: { lost: number } = { lost: 0 };
    const counting = { failsAt: 0 };
    const start = () =>
      webhookOverflowObject(
        webhookOverflowStore(sqlite(database, counting), limits),
        {
          get: Effect.sync(() => alarm.at),
          set: (at) =>
            Effect.sync(() => {
              alarm.at = at;
            }),
        },
        {
          send: (delivery: DeliveryToSave) =>
            Effect.promise(async (): Promise<ReplayOutcome> => {
              running.now += 1;
              running.most = Math.max(running.most, running.now);
              const response = await handler(
                new Request(
                  `https://api.internal${savedDeliveriesPath}/${delivery.app}/${delivery.subscription}`,
                  { method: "POST", body: Uint8Array.from(delivery.sealed) },
                ),
                context,
              );
              running.now -= 1;
              if (replies.lost > 0) {
                replies.lost -= 1;
                return replayOutcome(500, null);
              }
              return replayOutcome(response.status, response.headers.get(replayOutcomeHeader));
            }).pipe(
              Effect.tap(() => {
                const takes = replayTakesMs((replays += 1));
                return takes === 0 ? Effect.void : Effect.orDie(clock.advance(takes));
              }),
            ),
          erase: Effect.sync(() => {
            alarm.erased += 1;
            for (const table of ["deliveries", "counts", "pace"])
              database.exec(`DROP TABLE IF EXISTS ${table}`);
          }),
        },
        limits,
      );
    let replays = 0;
    let object = start();
    const triedAgain: Array<number | undefined> = [];
    const storage = {
      waiting: ({ subscription, id }: DeliveryName) =>
        saving === "refuses" ? Effect.fail("not reached") : object.waiting(subscription, id),
      seal: (subscription: string, content: Parameters<typeof Redacted.make>[0]) =>
        credentials.encrypt(subscription as WebhookId, Redacted.make(content as never)),
      open: (subscription: string, sealed: Uint8Array) =>
        Effect.map(
          credentials.decrypt(subscription as WebhookId, Redacted.make(sealed)),
          Redacted.value,
        ),
      save: (delivery: DeliveryToSave) =>
        saving === "refuses"
          ? Effect.fail("not-saved" as const)
          : object
              .save(delivery)
              .pipe(
                Effect.flatMap((outcome) =>
                  saving === "loses" ? Effect.fail("unclear" as const) : Effect.succeed(outcome),
                ),
              ),
    };
    const hook = webhookCallback(executor as unknown as Parameters<typeof webhookCallback>[0]);
    const { handler, dispose } = HttpRouter.toWebHandler(
      HttpRouter.addAll([
        HttpRouter.route(
          "*",
          "/api/webhooks/:appId/:subscriptionId",
          savingOverflow(storage)(
            hook,
            Effect.map(FirstTryRefused, (first) => {
              triedAgain.push(first?.startedAt);
              return HttpServerResponse.empty({ status: 299 });
            }),
          ),
        ),
        HttpRouter.route(
          "POST",
          `${savedDeliveriesPath}/:appId/:subscriptionId`,
          replayedDelivery(storage)(hook),
        ),
      ]),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    const ring = Effect.gen(function* () {
      if (alarm.at === null) return false;
      const now = yield* clock.now;
      if (alarm.at > now) yield* clock.advance(alarm.at - now);
      alarm.at = null;
      yield* object.alarm.pipe(Effect.provideService(Clock.Clock, clock.clock));
      return true;
    });
    const reports = Effect.suspend(() => object.report).pipe(
      Effect.provideService(Clock.Clock, clock.clock),
    );
    const report = Effect.map(
      reports,
      ([only]) =>
        only ?? { waiting: 0, oldest: null, handled: 0, failed: 0, unclear: 0, expired: 0 },
    );
    const ringWhile = (more: Effect.Effect<boolean>) =>
      Effect.gen(function* () {
        const rang: Array<number> = [];
        while (alarm.at !== null && (yield* more)) {
          rang.push(alarm.at);
          yield* ring;
        }
        return rang;
      });
    return {
      letWaitingExpire,
      calls,
      running,
      alarm,
      tables,
      replies,
      counting,
      clock,
      ring,
      ringUntilSent: ringWhile(Effect.map(report, ({ waiting }) => waiting > 0)),
      ringUntilQuiet: ringWhile(Effect.succeed(true)),
      triedAgain,
      interruptWhileSending: () => void database.exec("UPDATE deliveries SET sent_at = saved_at"),
      restart: () => {
        object = start();
      },
      report,
      reports,
      stored: () =>
        database
          .prepare("SELECT sealed, sent_at FROM deliveries ORDER BY seq")
          .all() as unknown as ReadonlyArray<{ sealed: Uint8Array; sent_at: number | null }>,
      send: (
        options: {
          readonly id?: string;
          readonly body?: string;
          readonly headers?: Record<string, string>;
          readonly url?: string;
          readonly raw?: Uint8Array;
        } = {},
      ) =>
        Effect.promise(async () => {
          const response = await handler(
            new Request(options.url ?? callback(app), {
              method: "POST",
              headers: {
                "x-github-delivery": options.id ?? "one",
                "x-hub-signature-256": "sha256=abc",
                "user-agent": "GitHub-Hookshot/1",
                ...options.headers,
              },
              body:
                options.raw === undefined ? (options.body ?? "{}") : Uint8Array.from(options.raw),
            }),
            context,
          );
          return { status: response.status, body: await response.text() };
        }),
    };
  });
