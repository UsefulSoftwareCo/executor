import { Effect, type Redacted } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { SqlClient } from "effect/sql";
import type { Executor, StorageError } from "@executor-js/sdk/core";
import { makeBroker, type Membership } from "./accounts.ts";
import { makeSettings } from "./settings.ts";
import { makeAccountEvents } from "./account-events.ts";
import { capabilityRoute } from "./capabilities.ts";
import { recordAppEvents, type MayUseApp } from "./events-sink.ts";
import type { CapabilitiesHandler } from "./host-client.ts";

export interface AccountCapabilitiesOptions {
  readonly sql: SqlClient.SqlClient;
  readonly executor: Executor;
  readonly encryptionKey: Redacted.Redacted<string>;
  readonly accountsUrl: (app: string) => Effect.Effect<string, StorageError>;
  readonly hookRetryAfterMs?: ReadonlyArray<number> | undefined;
  readonly overdueAfterMs?: number | undefined;
  readonly members: Membership;
  readonly mayUse: MayUseApp;
  readonly departedCredentialMs?: number | undefined;
}

export const accountCapabilityParts = (options: AccountCapabilitiesOptions) => {
  const broker = makeBroker({
    sql: options.sql,
    executor: options.executor,
    accountsUrl: options.accountsUrl,
    members: options.members,
    departedCredentialMs: options.departedCredentialMs,
  });
  const settings = makeSettings({
    sql: options.sql,
    encryptionKey: options.encryptionKey,
    settingsUrl: options.accountsUrl,
  });
  const events = makeAccountEvents({
    sql: options.sql,
    recordProfile: broker.recordProfile,
    retryAfterMs: options.hookRetryAfterMs,
    overdueAfterMs: options.overdueAfterMs,
  });
  return {
    broker,
    settings,
    events,
    appEvents: recordAppEvents(options.executor, options.sql, options.mayUse),
  };
};

export const accountCapabilities = (options: AccountCapabilitiesOptions): CapabilitiesHandler =>
  capabilityRoute(accountCapabilityParts(options));

export const accountCapabilitiesAnswer = (options: AccountCapabilitiesOptions) => {
  const route = accountCapabilities(options);
  return (request: Request): Effect.Effect<Response | undefined> =>
    Effect.gen(function* () {
      const response = yield* route.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(request),
        ),
      );
      return response === undefined ? undefined : HttpServerResponse.toWeb(response);
    }).pipe(
      Effect.catch(() =>
        Effect.succeed(HttpServerResponse.toWeb(HttpServerResponse.empty({ status: 400 }))),
      ),
    );
};

export const accountCapabilitiesFetch = (options: AccountCapabilitiesOptions) => {
  const answer = accountCapabilitiesAnswer(options);
  return (request: Request): Promise<Response | undefined> =>
    Effect.runPromise(Effect.scoped(answer(request)));
};
