import { Clock, Effect, Schema } from "effect";
import { ProviderDefinition } from "../contracts/provider.ts";
import type { AccountId, OwnerId, ProviderId } from "../contracts/shared.ts";
import { query, type Query } from "./database.ts";
import { browserService, type ManagedBrowser } from "./managed-browser.ts";

export const queueBrowserErasure = (
  tx: Query,
  account: { id: AccountId; owner: OwnerId; provider: ProviderId },
) =>
  Effect.gen(function* () {
    const provider = yield* query(() =>
      tx.findFirst("providers", { where: (b) => b("id", "=", account.provider) }),
    );
    if (!provider || !Schema.is(ProviderDefinition)(provider.definition)) return;
    const def = provider.definition;
    if (!def.browser) return;
    yield* query(() =>
      tx.create("browserErasures", {
        id: account.id,
        owner: account.owner,
        retryAt: new Date(0),
      }),
    );
  });

export const queueOrganizationErasure = (tx: Query, owner: OwnerId) =>
  Effect.gen(function* () {
    if (!owner.startsWith("organization:")) return;
    yield* query(() => tx.deleteMany("browserErasures", { where: (b) => b("owner", "=", owner) }));
    yield* query(() =>
      tx.create("browserErasures", {
        id: owner,
        owner,
        retryAt: new Date(0),
      }),
    );
  });

export const browserErasures = (db: Query, browser: ManagedBrowser | undefined) => {
  if (browser === undefined)
    return {
      attempt: () => Effect.void,
      retry: Effect.void,
      nextRetry: Effect.succeed(null),
    };
  const attempt = (id: string) =>
    Effect.gen(function* () {
      const row = yield* query(() =>
        db.findFirst("browserErasures", { where: (b) => b("id", "=", id) }),
      );
      if (!row) return;
      const erased = yield* Effect.tryPromise(async (signal) =>
        (await browserService()).eraseBrowserData(browser, row, signal),
      ).pipe(Effect.timeout("15 seconds"), Effect.isSuccess);
      if (erased)
        return yield* query(() =>
          db.deleteMany("browserErasures", { where: (b) => b("id", "=", id) }),
        );
      const now = yield* Clock.currentTimeMillis;
      yield* query(() =>
        db.updateMany("browserErasures", {
          where: (b) => b("id", "=", id),
          set: { retryAt: new Date(now + 60000) },
        }),
      );
      yield* Effect.logWarning("Browser profile cleanup queued for retry");
    }).pipe(Effect.catch(() => Effect.logWarning("Browser cleanup unavailable")));
  const retry = Effect.gen(function* () {
    const now = new Date(yield* Clock.currentTimeMillis);
    const due = yield* query(() =>
      db.findMany("browserErasures", {
        select: ["id"],
        where: (b) => b("retryAt", "<=", now),
        orderBy: ["retryAt", "asc"],
        limit: 8,
      }),
    );
    yield* Effect.forEach(due, (row) => attempt(row.id), { concurrency: 4, discard: true });
  }).pipe(Effect.catch(() => Effect.logWarning("Browser cleanup unavailable")));
  const nextRetry = query(() =>
    db.findMany("browserErasures", {
      select: ["retryAt"],
      orderBy: ["retryAt", "asc"],
      limit: 1,
    }),
  ).pipe(Effect.map((rows) => rows[0]?.retryAt ?? null));
  return { attempt, retry, nextRetry };
};
