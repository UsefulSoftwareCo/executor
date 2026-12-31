import { appsHostAgentAccounts, OnlyKeptListings } from "@executor-js/apps-host/portable";
import {
  AccountId,
  CredentialReferenceHost,
  invocationEntries,
  type AppAccounts,
  type AppId,
  type CatalogReadOptions,
  type Executor,
} from "@executor-js/sdk/core";
import { Effect } from "effect";
import { OnlyKeptValues, onePasswordSource } from "../contracts/one-password.ts";
import { localOperator } from "./apps-host.ts";
import type { OnePassword } from "./one-password.ts";

export const onePasswordPointers = (executor: Executor) => (account: AccountId) =>
  executor[CredentialReferenceHost]
    .references({ account })
    .pipe(
      Effect.map((references) =>
        Object.values(references).filter(({ source }) => source === onePasswordSource),
      ),
    );

const notKnown = {
  problem: "Executor could not look up where this account's key is kept.",
  action:
    "Reload this page. If it stays like this, enter the credentials again under Update credentials.",
};

const keyPlace = (executor: Executor) => {
  const pointers = onePasswordPointers(executor);
  return (account: AccountId) =>
    pointers(account).pipe(
      Effect.map((found) => ({ known: true as const, pointers: found, asks: found.length > 0 })),
      Effect.catch((error) =>
        Effect.succeed(
          error._tag === "AccountNotFound"
            ? { known: true as const, pointers: [], asks: false }
            : { known: false as const, asks: error._tag === "StorageError" },
        ),
      ),
    );
};

const lastProblem = (executor: Executor, onePassword: OnePassword) => {
  const place = keyPlace(executor);
  return (account: AccountId) =>
    Effect.gen(function* () {
      const found = yield* place(account);
      if (!found.known) return { ...found, problem: notKnown };
      const problems = yield* Effect.forEach(found.pointers, onePassword.problemOf);
      return { ...found, problem: problems.find((each) => each !== undefined) };
    });
};

export const whereKeyIs = (executor: Executor, onePassword: OnePassword) => {
  const last = lastProblem(executor, onePassword);
  return (account: AccountId) =>
    Effect.map(last(account), ({ known, asks, problem }) => ({
      ...(known && asks ? { keptIn: "1Password" as const } : {}),
      ...(problem === undefined
        ? {}
        : { keyProblem: { problem: problem.problem, action: problem.action } }),
    }));
};

export const guardedByOnePassword = (executor: Executor, onePassword: OnePassword) => {
  const last = lastProblem(executor, onePassword);
  const guarded = (account: string) =>
    Effect.map(last(AccountId.make(account)), ({ known, asks, problem }) =>
      known && !asks
        ? []
        : [
            [
              account,
              {
                asks,
                ...(problem === undefined
                  ? {}
                  : { unread: `${problem.problem} ${problem.action}` }),
              },
            ] as const,
          ],
    );
  return (accounts: ReadonlyArray<string>) =>
    Effect.map(
      Effect.forEach(accounts, guarded, { concurrency: 8 }),
      (found) => new Map(found.flat()),
    );
};

const servedLinks = (executor: Executor, app: AppId) => {
  const agents = appsHostAgentAccounts(executor);
  return agents === undefined
    ? Effect.succeed([])
    : Effect.forEach(
        [{ kind: "app" }, { kind: "user", userId: localOperator.user.id }] as const,
        (owner) => agents.links({ app, owner }),
      ).pipe(Effect.map((links) => links.flat().map(({ account }) => AccountId.make(account))));
};

export const savedCatalog = (executor: Executor, onePassword: OnePassword) => {
  const place = keyPlace(executor);
  const mayUse = (account: AccountId) => Effect.map(place(account), ({ asks }) => asks);
  const some = (accounts: ReadonlyArray<AccountId>, test: typeof mayUse) =>
    Effect.map(Effect.forEach([...new Set(accounts)], test, { concurrency: 8 }), (found) =>
      found.includes(true),
    );
  const notHeld = (account: AccountId) =>
    Effect.flatMap(place(account), (found) =>
      found.known
        ? Effect.map(Effect.forEach(found.pointers, onePassword.holds), (held) =>
            held.includes(false),
          )
        : Effect.succeed(found.asks),
    );
  return <A, E, R>(
    { app, accounts }: { readonly app: AppId; readonly accounts?: AppAccounts | undefined },
    show: (options: CatalogReadOptions) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const used =
        accounts === undefined ? [] : invocationEntries(accounts).flatMap(([, linked]) => linked);
      const options = {
        refreshStale: !(yield* some(used, notHeld)),
        apart: yield* some(used, mayUse),
      };
      const kept = yield* Effect.flatMap(servedLinks(executor, app), (links) =>
        some(links, mayUse),
      );
      return yield* show(options).pipe(Effect.provideService(OnlyKeptListings, kept));
    }).pipe(Effect.provideService(OnlyKeptValues, true));
};
