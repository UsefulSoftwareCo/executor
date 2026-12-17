import { HostedMobileApi } from "@executor-js/hosted-server/mobile/contracts";
import type { AppSignInId } from "@executor-js/hosted-server/app-ui/contracts";
import type { OrganizationId } from "@executor-js/hosted-server/organization";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { AppHasNoPage, cloud, SignedOut } from "../contracts/cloud.ts";
import { currentSession } from "./auth.ts";

const client = Effect.gen(function* () {
  const session = yield* currentSession;
  return yield* HttpApiClient.make(HostedMobileApi, {
    baseUrl: cloud.api,
    transformClient: (http) =>
      http.pipe(HttpClient.mapRequest(HttpClientRequest.bearerToken(session.accessToken))),
  });
}).pipe(Effect.provide(FetchHttpClient.layer));

const revoked = () => Effect.fail(new SignedOut());

export const context = client.pipe(
  Effect.flatMap((api) => api.context.get()),
  Effect.catchTag("Unauthorized", revoked),
);

export const apps = (organization: OrganizationId) =>
  Effect.gen(function* () {
    const api = yield* client;
    const inventory = yield* api.organization.inventory({ params: { organization } });
    return yield* Effect.forEach(
      inventory.apps,
      (app) =>
        app.activeVersion === null
          ? Effect.succeed({ app, url: null })
          : api.appUi.location({ params: { organization, app: app.id } }).pipe(
              Effect.map((location) => ({
                app,
                url: location.status === "ready" ? location.url : null,
              })),
              Effect.orElseSucceed(() => ({ app, url: null })),
            ),
      { concurrency: 4 },
    );
  }).pipe(Effect.catchTag("Unauthorized", revoked));

export const appPage = (organization: OrganizationId, id: string) =>
  Effect.gen(function* () {
    const api = yield* client;
    const inventory = yield* api.organization.inventory({ params: { organization } });
    const app = inventory.apps.find((candidate) => candidate.id === id);
    if (app === undefined) return yield* new AppHasNoPage();
    const location = yield* api.appUi.location({ params: { organization, app: app.id } });
    if (location.status !== "ready") return yield* new AppHasNoPage();
    return { name: app.name, url: location.url };
  }).pipe(Effect.catchTag("Unauthorized", revoked));

export const pendingApprovals = (organization: OrganizationId) =>
  client.pipe(
    Effect.flatMap((api) =>
      api.schedules.runs({ params: { organization }, query: { pending: true } }),
    ),
    Effect.catchTag("Unauthorized", revoked),
  );

export const approvalPage = (slug: string, run: string) =>
  `${cloud.dashboard}/org/${encodeURIComponent(slug)}/approvals/${encodeURIComponent(run)}`;

export const approveAppSignIn = (organization: OrganizationId, request: AppSignInId) =>
  client.pipe(
    Effect.flatMap((api) => api.appUi.signIn({ params: { organization }, payload: { request } })),
    Effect.map(({ location }) => location),
    Effect.catchTag("Unauthorized", revoked),
  );
