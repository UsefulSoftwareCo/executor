import { orNewFormatAccounts } from "@executor-js/apps-host";
import { newFormatRequireRequirement } from "./new-format-app-accounts.ts";
import { Effect, Layer, Redacted } from "effect";
import {
  accountConnectKey,
  accountConnectValid,
  signAccountConnect,
  withAccountConnectToken,
} from "@executor-js/apps-host/connect-return";
import { HttpApiBuilder } from "effect/http-api";
import {
  type Executor,
  CredentialsError,
  browserSite,
  newBrowserProfile,
  type AccountId,
  type AccountScope,
  type AppId,
  type CreateAccountConnection,
} from "@executor-js/sdk/core";
import {
  AccountConnectApi,
  ConnectionLinkRejected,
  type ConnectionGrant,
} from "../contracts/account-connections.ts";
import { AuthForbidden, PairingUnauthorized } from "../contracts/auth.ts";
import { RequirementMismatch } from "../contracts/requirement-mismatch.ts";
import { OAuthCallbackPath } from "../contracts/dashboard.ts";
import type { ServerConfig } from "../contracts/config.ts";
import { localBearer, localRequest, requestOrigin } from "./auth.ts";
import { connectOptions, connectionClient } from "./oauth-clients.ts";
import { executorAppOwner, localOwner } from "./owners.ts";
import { requireScopedRequirement } from "./app-accounts.ts";

export const connectForApp = (
  executor: Executor,
  managedApp: AppId | undefined,
  input: Omit<typeof CreateAccountConnection.Type, "owner">,
) => {
  const owner = input.target.app === managedApp ? executorAppOwner : localOwner;
  return executor.apps
    .get({ app: input.target.app, owner })
    .pipe(Effect.andThen(executor.accountConnections.create({ ...input, owner })));
};

export const connectionKey = (config: ServerConfig, crypto: Crypto) =>
  accountConnectKey(crypto, Redacted.value(config.apiKey)).pipe(
    Effect.mapError(() => new CredentialsError()),
  );

export const connectionTokenValid = accountConnectValid;

export const connectionUrl = (crypto: Crypto, key: CryptoKey, connection: string, origin: string) =>
  Effect.map(
    signAccountConnect(crypto, key, connection).pipe(Effect.mapError(() => new CredentialsError())),
    (token) =>
      new URL(
        withAccountConnectToken(
          new URL(`/account-connect/${encodeURIComponent(connection)}`, origin).href,
          token,
        ),
      ),
  );

export const accountConnectHandlers = (
  executor: Executor,
  config: ServerConfig,
  crypto: Crypto,
  managed: { readonly app: AppId; readonly account: AccountId },
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const key = yield* connectionKey(config, crypto);
      const authorize = (grant: ConnectionGrant) =>
        Effect.gen(function* () {
          const request = yield* localRequest(config.port, config.browserOrigin);
          const valid = yield* accountConnectValid(
            crypto,
            key,
            grant.connection,
            Redacted.value(grant.token),
          );
          if (!valid) return yield* new ConnectionLinkRejected();
          return request;
        });
      const requested = (payload: Omit<typeof CreateAccountConnection.Type, "owner">) =>
        Effect.gen(function* () {
          const request = yield* localRequest(config.port, config.browserOrigin);
          if (request.headers.origin !== undefined) return yield* new AuthForbidden();
          if (!localBearer(config, request.headers.authorization))
            return yield* new PairingUnauthorized();
          if (payload.account === managed.account || payload.target.app === managed.app)
            return yield* new ConnectionLinkRejected();
          return { request, connection: yield* connectForApp(executor, managed.app, payload) };
        });
      const issue = (payload: Omit<typeof CreateAccountConnection.Type, "owner">) =>
        Effect.gen(function* () {
          const { request, connection } = yield* requested(payload);
          const url = yield* connectionUrl(
            crypto,
            key,
            connection.id,
            requestOrigin(config, request),
          );
          return {
            connection: connection.id,
            url: Redacted.make(url.href),
            expiresAt: connection.expiresAt,
          };
        });
      const scopeConnect =
        (scope: AccountScope) =>
        ({
          params,
          payload,
        }: {
          readonly params: { readonly app: AppId; readonly requirement: string };
          readonly payload: { readonly account?: AccountId | undefined };
        }) =>
          orNewFormatAccounts(
            executor,
            params.app,
            newFormatRequireRequirement(executor, { ...params, scope }),
          )(requireScopedRequirement(executor, { ...params, scope })).pipe(
            Effect.andThen(
              issue({
                target: { app: params.app, requirement: params.requirement, scope },
                ...(payload.account === undefined ? {} : { account: payload.account }),
              }),
            ),
          );
      const handlers = HttpApiBuilder.group(AccountConnectApi, "accountConnect", (handlers) =>
        handlers
          .handle("issue", ({ payload }) => issue(payload))
          .handle("appConnect", scopeConnect("app"))
          .handle("userConnect", scopeConnect("user"))
          .handle("appBrowserProfile", ({ params, payload }) =>
            Effect.gen(function* () {
              const target = { ...params, scope: "app" as const };
              const { definition } = yield* requireScopedRequirement(executor, target);
              if (!browserSite(definition))
                return yield* new RequirementMismatch({ ...target, reason: "browser" });
              const { connection } = yield* requested({ target });
              return yield* executor.accountConnections.submit({
                connection: connection.id,
                ...payload,
                ...newBrowserProfile(),
              });
            }),
          )
          .handle("read", ({ payload }) =>
            authorize(payload).pipe(Effect.andThen(executor.accountConnections.get(payload))),
          )
          .handle("cancel", ({ payload }) =>
            authorize(payload).pipe(Effect.andThen(executor.accountConnections.cancel(payload))),
          )
          .handle("submit", ({ payload }) =>
            authorize(payload).pipe(Effect.andThen(executor.accountConnections.submit(payload))),
          )
          .handle("oauthSetup", ({ payload }) =>
            Effect.gen(function* () {
              const request = yield* authorize(payload);
              const connection = yield* executor.accountConnections.get(payload);
              return yield* connectOptions(executor, {
                owner: connection.owner,
                provider: connection.provider.id,
                method: payload.method,
                redirectUri: new URL(OAuthCallbackPath, requestOrigin(config, request)).href,
              });
            }),
          )
          .handle("startOAuth", ({ payload }) =>
            Effect.gen(function* () {
              const request = yield* authorize(payload);
              const connection = yield* executor.accountConnections.get(payload);
              const { client: selected, ...rest } = payload;
              const client = yield* connectionClient(connection, {
                method: payload.method,
                client: selected,
              });
              return yield* executor.accountConnections.startOAuth({
                ...rest,
                ...(client === undefined ? {} : { client }),
                redirectUri: new URL(OAuthCallbackPath, requestOrigin(config, request)).href,
              });
            }),
          )
          .handle("completeOAuth", ({ payload }) =>
            authorize(payload).pipe(
              Effect.andThen(executor.accountConnections.completeOAuth(payload)),
            ),
          ),
      );
      return handlers;
    }),
  );
