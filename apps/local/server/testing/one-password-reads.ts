import * as NodeServices from "@effect/platform-node/NodeServices";
import { OnlyKeptListings } from "@executor-js/apps-host/portable";
import {
  AccountId,
  AppId,
  CredentialReferenceHost,
  CredentialsError,
  type CredentialReferences,
  type Executor,
  OwnerId,
  StorageError,
} from "@executor-js/sdk/core";
import { ConfigProvider, Effect, Fiber, FileSystem, Layer, Redacted } from "effect";
import { HttpServerRequest } from "effect/http";
import { checksOnAPage } from "../../../../packages/apps-host/testing/account-page.ts";
import { AppsHostAgentAccounts } from "../../../../packages/apps-host/src/node/executor.ts";
import { openOnePassword, type OnePassword } from "../src/implementation/one-password.ts";
import type { ServerConfig } from "../src/contracts/config.ts";
import { localPagesAccess } from "../src/implementation/apps-host.ts";
import type { LocalAuth } from "../src/implementation/auth.ts";
import {
  guardedByOnePassword,
  savedCatalog,
  whereKeyIs,
} from "../src/implementation/saved-catalog.ts";

interface Item {
  readonly opPath: string;
  readonly connection: string;
  readonly reference: string;
}

interface Links {
  readonly app: ReadonlyArray<string>;
  readonly user: ReadonlyArray<string>;
}

const reader = (connection: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const directory = yield* files.makeTempDirectoryScoped();
    const { source } = yield* openOnePassword(directory, Redacted.make("ab".repeat(32)));
    return (reference: string, refused?: string) =>
      source
        .read({
          references: { key: { source: "1password", connection, reference } },
          ...(refused === undefined ? {} : { rejected: { key: Redacted.make(refused) } }),
        })
        .pipe(Effect.map(({ key }) => (key === undefined ? undefined : Redacted.value(key))));
  });

const provided = (opPath: string) =>
  Layer.merge(
    NodeServices.layer,
    ConfigProvider.layer(ConfigProvider.fromUnknown({ EXECUTOR_OP_PATH: opPath })),
  );

const reason = (error: CredentialsError) => Effect.succeed({ failed: error.unavailable?.reason });

export const readsAfterAnOlderRead = <E1, E2>(
  input: Item & {
    readonly asked: Effect.Effect<void, E1>;
    readonly approveOnlyTheOpenQuestion: Effect.Effect<void, E2>;
    readonly refused: string;
  },
) =>
  Effect.gen(function* () {
    const read = yield* reader(input.connection);
    const running = yield* Effect.forkChild(read(input.reference), { startImmediately: true });
    yield* input.asked;
    const fresh = yield* Effect.forkChild(
      Effect.catch(read(input.reference, input.refused), reason),
      { startImmediately: true },
    );
    yield* input.approveOnlyTheOpenQuestion;
    return {
      running: yield* Fiber.join(running),
      refused: yield* Fiber.join(fresh),
      next: yield* Effect.catch(read(input.reference), reason),
    };
  }).pipe(Effect.scoped, Effect.provide(provided(input.opPath)));

export const readsAfterARefusal = <E>(input: Item & { readonly decline: Effect.Effect<void, E> }) =>
  Effect.gen(function* () {
    const read = yield* reader(input.connection);
    const first = yield* read(input.reference);
    yield* input.decline;
    const refused = yield* Effect.catch(read(input.reference, first), reason);
    const next = yield* Effect.catch(read(input.reference), reason);
    return { first, refused, next };
  }).pipe(Effect.scoped, Effect.provide(provided(input.opPath)));

export const readsWhileAValueIsRefused = <E1, E2>(
  input: Item & {
    readonly asked: Effect.Effect<void, E1>;
    readonly approve: Effect.Effect<void, E2>;
    readonly another: string;
    readonly refused: string;
  },
) =>
  Effect.gen(function* () {
    const read = yield* reader(input.connection);
    const reading = (reference: string, refused?: string) =>
      Effect.forkChild(read(reference, refused), { startImmediately: true });
    const running = yield* reading(input.reference);
    yield* input.asked;
    const refused = yield* reading(input.reference, input.refused);
    const joined = yield* reading(input.reference);
    const last = yield* reading(input.another);
    yield* input.approve;
    const answers = {
      running: yield* Fiber.join(running),
      joined: yield* Fiber.join(joined),
      last: yield* Fiber.join(last),
    };
    yield* Effect.yieldNow;
    return {
      ...answers,
      refused: refused.pollUnsafe() === undefined ? "still waiting" : yield* Fiber.join(refused),
    };
  }).pipe(Effect.scoped, Effect.provide(provided(input.opPath)));

const references = (
  account: string,
): Effect.Effect<CredentialReferences, StorageError | CredentialsError> => {
  if (account === "acc_unknown") return Effect.fail(new StorageError());
  if (account === "acc_spoiled") return Effect.fail(new CredentialsError());
  return Effect.succeed(
    account.startsWith("acc_typed")
      ? {}
      : {
          key: {
            source: "1password",
            connection: "account:any",
            reference: `op://a/${account}/c`,
          },
        },
  );
};

const executorWithAccounts = (links: Links, lookUp = references) =>
  Object.assign({} as Executor, {
    [CredentialReferenceHost]: {
      references: ({ account }: { readonly account: string }) =>
        Effect.suspend(() => lookUp(account)),
    },
    [AppsHostAgentAccounts]: {
      links: ({ owner }: { readonly owner: { readonly kind: "app" | "user" } }) =>
        Effect.succeed(links[owner.kind].map((account) => ({ account }))),
    },
  });

const onePassword = Object.assign({} as OnePassword, {
  holds: () => Effect.succeed(true),
  problemOf: ({ reference }: { readonly reference: string }) =>
    Effect.succeed(
      reference.includes("acc_locked")
        ? { problem: "1Password is locked.", action: "Unlock 1Password, then try again." }
        : undefined,
    ),
});

const anyAccounts = executorWithAccounts({ app: [], user: [] });

export const whereItsKeyIs = (account: string) =>
  whereKeyIs(anyAccounts, onePassword)(AccountId.make(account));

export const keepsListingsOnAPage = (links: Links) =>
  savedCatalog(executorWithAccounts(links), onePassword)(
    { app: AppId.make("app_served") },
    () => OnlyKeptListings,
  );

const guardOn = (executor: Executor) =>
  localPagesAccess(
    {} as ServerConfig,
    {} as LocalAuth,
    guardedByOnePassword(executor, onePassword),
  )({
    action: "connections.return",
    app: { id: AppId.make("app_served"), owner: OwnerId.make("local") },
    startedBy: "local",
  }).pipe(
    Effect.flatMap((person) => Effect.fromNullishOr(person.guardedAccounts)),
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(new Request("http://local.test")),
    ),
  );

export const guardedOnAPage = (accounts: ReadonlyArray<string>) =>
  guardOn(anyAccounts).pipe(
    Effect.flatMap((read) => read(accounts)),
    Effect.map((found) => Object.fromEntries(found)),
  );

export const appPage = (
  accounts: ReadonlyArray<string>,
  { failsOnceFor }: { readonly failsOnceFor?: string } = {},
) =>
  Effect.suspend(() => {
    const failing = new Set(failsOnceFor === undefined ? [] : [failsOnceFor]);
    const lookUp = (account: string) =>
      failing.delete(account) ? Effect.fail(new StorageError()) : references(account);
    return Effect.flatMap(guardOn(executorWithAccounts({ app: [], user: [] }, lookUp)), (guard) =>
      checksOnAPage(accounts, guard),
    );
  });
