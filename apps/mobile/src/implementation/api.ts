import { HostedMobileApi } from "@executor-js/hosted-server/mobile/contracts";
import type { AppSignInId } from "@executor-js/hosted-server/app-ui/contracts";
import * as SecureStore from "expo-secure-store";
import { randomUUID } from "expo-crypto";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import {
  AppHasNoPage,
  cloud,
  CloudUnavailable,
  type Session,
  SignedOut,
} from "../contracts/cloud.ts";
import { refresh, revokeGrant } from "./auth.ts";
import { makeIdentities, type Workspace } from "./identities.ts";

const authorized = (session: Session) =>
  HttpApiClient.make(HostedMobileApi, {
    baseUrl: cloud.api,
    transformClient: (http) =>
      http.pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(session.accessToken))),
  }).pipe(Effect.provide(FetchHttpClient.layer));

const revoked = () => Effect.fail(new SignedOut());

export const accounts = makeIdentities({
  read: SecureStore.getItemAsync,
  write: SecureStore.setItemAsync,
  remove: SecureStore.deleteItemAsync,
  newId: randomUUID,
  refresh,
  revoke: revokeGrant,
  context: (session) =>
    authorized(session).pipe(
      Effect.flatMap((api) => api.context.identity()),
      Effect.map(({ userId, email, organization, slug }) => ({
        userId,
        email,
        organization,
        slug,
      })),
      Effect.mapError((error) =>
        error._tag === "Unauthorized" || error._tag === "OrganizationForbidden"
          ? new SignedOut()
          : new CloudUnavailable(),
      ),
    ),
});

const client = (workspace: Workspace) =>
  accounts.session(workspace.id).pipe(Effect.flatMap(authorized));

export const apps = (workspace: Workspace) =>
  Effect.gen(function* () {
    const api = yield* client(workspace);
    const inventory = yield* api.organization.inventory({
      params: { organization: workspace.organization },
    });
    return yield* Effect.forEach(
      inventory.apps,
      (app) =>
        app.activeVersion === null
          ? Effect.succeed({ app, url: null })
          : api.appUi
              .location({ params: { organization: workspace.organization, app: app.id } })
              .pipe(
                Effect.map((location) => ({
                  app,
                  url: location.status === "ready" ? location.url : null,
                })),
                Effect.orElseSucceed(() => ({ app, url: null })),
              ),
      { concurrency: 4 },
    );
  }).pipe(Effect.catchTag("Unauthorized", revoked));

export const appPage = (workspace: Workspace, id: string) =>
  Effect.gen(function* () {
    const api = yield* client(workspace);
    const inventory = yield* api.organization.inventory({
      params: { organization: workspace.organization },
    });
    const app = inventory.apps.find((candidate) => candidate.id === id);
    if (app === undefined) return yield* new AppHasNoPage();
    const location = yield* api.appUi.location({
      params: { organization: workspace.organization, app: app.id },
    });
    if (location.status !== "ready") return yield* new AppHasNoPage();
    return { name: app.name, url: location.url };
  }).pipe(Effect.catchTag("Unauthorized", revoked));

export const pendingApprovals = (workspace: Workspace) =>
  client(workspace).pipe(
    Effect.flatMap((api) =>
      api.schedules.runs({
        params: { organization: workspace.organization },
        query: { pending: true },
      }),
    ),
    Effect.catchTag("Unauthorized", revoked),
  );

export const approveAppSignIn = (workspace: Workspace, request: AppSignInId) =>
  client(workspace).pipe(
    Effect.flatMap((api) =>
      api.appUi.signIn({ params: { organization: workspace.organization }, payload: { request } }),
    ),
    Effect.map(({ location }) => location),
    Effect.catchTag("Unauthorized", revoked),
  );
