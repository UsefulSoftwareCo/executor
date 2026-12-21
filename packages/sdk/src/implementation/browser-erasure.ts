import { Clock, Effect, Schema } from "effect";
import { ProviderDefinition } from "../contracts/provider.ts";
import {
  type AccountId,
  type OwnerId,
  type ProviderId,
  StorageError,
} from "../contracts/shared.ts";
import { query, type Query } from "./database.ts";
import { managedBrowserSecretHeader, type ManagedBrowser } from "./managed-browser.ts";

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
        site: null,
        apps: [],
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
        site: null,
        apps: [],
        retryAt: new Date(0),
      }),
    );
  });

const send = async (browser: ManagedBrowser, owner: OwnerId, body: object, signal: AbortSignal) => {
  const response = await fetch(new URL("/erase", browser.url), {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      "content-type": "application/json",
      [managedBrowserSecretHeader]: browser.secret,
      "x-executor-organization": owner.replace(/^organization:/u, ""),
    },
    body: JSON.stringify(body),
  });
  await response.body?.cancel();
  if (response.status !== 204) throw new Error("Browser erasure unavailable");
};

export const browserErasures = (db: Query, browser: ManagedBrowser | undefined) => {
  const erase = (owner: OwnerId, body: object) =>
    browser
      ? Effect.tryPromise((signal) => send(browser, owner, body, signal)).pipe(
          Effect.timeout("15 seconds"),
          Effect.mapError(() => new StorageError()),
        )
      : Effect.void;
  const deliver = (id: string) =>
    Effect.gen(function* () {
      if (!browser) return;
      const row = yield* query(() =>
        db.findFirst("browserErasures", { where: (b) => b("id", "=", id) }),
      );
      if (!row) return;
      if (row.id === row.owner && row.owner.startsWith("organization:")) {
        yield* erase(row.owner, { scope: "organization" });
      } else {
        yield* erase(row.owner, { scope: "account", account: id });
      }
      yield* query(() => db.deleteMany("browserErasures", { where: (b) => b("id", "=", id) }));
    });
  const attempt = (id: string) =>
    deliver(id).pipe(
      Effect.catch(() =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          yield* query(() =>
            db.updateMany("browserErasures", {
              where: (b) => b("id", "=", id),
              set: { retryAt: new Date(now + 60000) },
            }),
          );
          yield* Effect.logWarning("Browser profile cleanup queued for retry");
        }),
      ),
      Effect.catch(() => Effect.logWarning("Browser cleanup unavailable")),
    );
  const retry = Effect.gen(function* () {
    if (!browser) return;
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
  return { attempt, retry };
};
