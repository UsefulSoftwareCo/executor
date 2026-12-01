import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { randomUUID } from "node:crypto";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Resource } from "../support/contracts.ts";
import { appsManifest } from "../support/apps-release.ts";
import { connectionsPath } from "../support/app-accounts.ts";
import { oauthSetupIssuer } from "../support/oauth-setup-issuer.ts";
import { scenarios } from "../test-plan.ts";

const Deployed = Schema.Struct({ id: Schema.String });
const Redirect = Schema.Struct({
  status: Schema.Literal("redirect"),
  authorizationUrl: Schema.String,
  redirectUri: Schema.String,
});
const Connection = Schema.Struct({
  state: Schema.Record(Schema.String, Schema.Unknown),
});
const accountKeys = ["createdAt", "description", "id", "label", "method", "owner", "provider"];
const completedKeys = ["account", "status"];
const client = { clientId: "confidential-client", clientSecret: "synthetic-manual-secret" };

const keysOf = (value: unknown) =>
  typeof value === "object" && value !== null ? Object.keys(value).sort() : [];

layer(HostedLive, { excludeTestServices: true })(
  "Today's account connections with the new format off",
  (it) => {
    it.effect(scenarios.selfHostAccountCheckOffUnchanged.title, (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            actors = yield* Actors,
            http = yield* HttpClient.HttpClient;
          const issuer = yield* oauthSetupIssuer;
          const prefix = `/api/organizations/${actors.organization.id}`;
          const signInOrigin = issuer.origin.replace("127.0.0.1", "localhost");
          const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
            name: `Off unchanged ${randomUUID().slice(0, 8)}`,
            files: [
              {
                path: "index.ts",
                content: `import { defineApp, defineProvider, oauth2, object, router, secrets, string } from "apps";
const keyed = defineProvider({
  name: "Keyed service",
  auth: { key: secrets({ label: "API key", fields: object({ token: string() }) }) },
  async health() {
    return {};
  },
});
const signed = defineProvider({name:"Signed service",auth:{oauth:oauth2(${JSON.stringify({
                  authorizationUrl: `${signInOrigin}/authorize`,
                  tokenUrl: `${issuer.origin}/token`,
                  issuer: signInOrigin,
                  scopes: ["read"],
                })})}});
export default defineApp({ user: { accounts: { keyed, signed } } }, async () => ({ tools: router({}) }));
`,
              },
              appsManifest,
            ],
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const app = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            api.request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.orDie),
          );
          const appPath = `${prefix}/apps/${app.id}`;
          const connect = (requirement: string) =>
            Effect.map(
              Effect.flatMap(
                api.request(
                  actors.owner,
                  "POST",
                  connectionsPath(appPath, "user", requirement),
                  {},
                ),
                (response) => body(Resource, response),
              ),
              (created) => created.id,
            );
          const stateOf = (connection: string) =>
            Effect.flatMap(
              api.request(actors.owner, "GET", `${prefix}/connections/${connection}`),
              (response) => body(Connection, response),
            ).pipe(Effect.map((read) => read.state));

          const keyConnection = yield* connect("keyed");
          const submitted = yield* api.request(
            actors.owner,
            "POST",
            `${prefix}/connections/${keyConnection}/submit`,
            { method: "key", label: "Off key", fields: { token: `off-${randomUUID()}` } },
          );
          expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
          expect(keysOf(submitted.body), "a key submit answers today's account").toEqual(
            accountKeys,
          );
          const keyState = yield* stateOf(keyConnection);
          expect(keyState["status"]).toBe("completed");
          expect(keysOf(keyState), "a today's completed connection carries no check").toEqual(
            completedKeys,
          );

          yield* issuer.configure({ callbackIssuer: signInOrigin });
          const oauthConnection = yield* connect("signed");
          const started = yield* api.request(
            actors.owner,
            "POST",
            `${prefix}/connections/${oauthConnection}/oauth/start`,
            { method: "oauth", label: "Off sign-in", client },
          );
          expect(started.status, JSON.stringify(started.body)).toBe(200);
          const redirect = yield* body(Redirect, started);
          yield* issuer.allowClient({ ...client, redirect: redirect.redirectUri });
          const callback = yield* Effect.scoped(
            Effect.gen(function* () {
              const response = yield* HttpClient.withScope(http).get(redirect.authorizationUrl);
              expect(response.status).toBe(302);
              const location = response.headers.location;
              if (location === undefined)
                return yield* Effect.die("The issuer did not return a callback");
              return location;
            }),
          ).pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));
          const completed = yield* api.request(
            actors.owner,
            "POST",
            `${prefix}/connections/${oauthConnection}/oauth/complete`,
            { callbackUrl: callback },
          );
          expect(completed.status, JSON.stringify(completed.body)).toBe(200);
          expect(keysOf(completed.body), "an OAuth completion answers today's account").toEqual(
            accountKeys,
          );
          const oauthState = yield* stateOf(oauthConnection);
          expect(oauthState["status"]).toBe("completed");
          expect(keysOf(oauthState), "a today's completed sign-in carries no check").toEqual(
            completedKeys,
          );

          const statusOf = (path: string) =>
            api.request(actors.owner, "GET", path).pipe(
              Effect.map((response) => response.status),
              Effect.catchTag("RequestFailed", (failed) => Effect.succeed(failed.status)),
            );
          const appHostAccounts = yield* statusOf(
            `/dashboard/api/apps-host/apps/${app.id}/accounts`,
          );
          expect(
            appHostAccounts,
            "with the new format off no app host answers, so nothing checked either credential",
          ).toBe(404);
          const appHostRecords = yield* statusOf(
            `${prefix}/apps/${app.id}/records/calls?kind=internal`,
          );
          expect(
            appHostRecords,
            "with the new format off there is no app host record of any call, a check included",
          ).toBe(404);
        }),
      ),
    );
  },
);
