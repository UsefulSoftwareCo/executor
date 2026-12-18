import { expect } from "@effect/vitest";
import { hostedProduct, hostedTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./missing-app.verifies.ts";

type Hosted = Effect.Success<typeof hostedTestHost>;

const createApp = (host: Hosted, name: string) =>
  Effect.gen(function* () {
    const api = yield* host.api(HostedApi);
    const organization = host.organization.id;
    const release = yield* api.framework.release({ params: { organization } });
    return yield* api.appManagement.create({
      params: { organization },
      payload: {
        name,
        files: [
          {
            path: "index.ts",
            content: `import { defineApp } from "apps";\nexport default defineApp({}, {});\n`,
          },
          {
            path: "package.json",
            content: JSON.stringify({
              name: name.toLowerCase(),
              type: "module",
              dependencies: { apps: release.version },
            }),
          },
        ],
      },
    });
  });

const clients = (host: Hosted) =>
  Effect.gen(function* () {
    const session = yield* host.http();
    const anonymous = yield* host.http({ credential: "none" });
    const apiKey = anonymous.pipe(
      HttpClient.mapRequest(
        HttpClientRequest.bearerToken(Redacted.value(host.administratorCredential)),
      ),
    );
    return { session, apiKey };
  });

const appPath = (organization: string, app: string) =>
  `/api/organizations/${organization}/apps/${app}`;

const expectResponse = (
  client: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
  status: number,
  body: object,
) =>
  Effect.gen(function* () {
    const response = yield* client.execute(request);
    const route = `${request.method} ${request.url}`;
    expect(response.status, route).toBe(status);
    expect(yield* response.json, route).toMatchObject(body);
  });

const missing = "app_00000000-0000-4000-8000-000000000000";
const notFound = (app: string) => ({ _tag: "AppNotFound", app });
const forbidden = { _tag: "OrganizationForbidden" };
const invalid = { _tag: "RequestInvalid", part: "path" };

tests(declarations, {
  "missing-app-answers-not-found": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const { session, apiKey } = yield* clients(host);
      const path = (app: string) => appPath(host.organization.id, app);

      for (const client of [session, apiKey]) {
        for (const suffix of [
          "",
          "/versions",
          "/deployments",
          "/tools",
          "/skills",
          "/schedules",
          "/access",
          "/ui",
          "/icon",
        ])
          yield* expectResponse(
            client,
            HttpClientRequest.get(path(missing) + suffix),
            404,
            notFound(missing),
          );
        yield* expectResponse(
          client,
          HttpClientRequest.delete(path(missing)),
          404,
          notFound(missing),
        );
        yield* expectResponse(client, HttpClientRequest.get(path("my-app")), 400, invalid);
        yield* expectResponse(client, HttpClientRequest.delete(path("my-app")), 400, invalid);
      }

      const app = yield* createApp(host, "Removed");
      yield* expectResponse(apiKey, HttpClientRequest.get(path(app.id)), 200, {
        id: app.id,
        activeVersion: null,
        requirements: { accounts: {} },
      });
      yield* expectResponse(session, HttpClientRequest.delete(path(app.id)), 200, { app: app.id });
      for (const client of [session, apiKey]) {
        yield* expectResponse(client, HttpClientRequest.get(path(app.id)), 404, notFound(app.id));
        yield* expectResponse(
          client,
          HttpClientRequest.delete(path(app.id)),
          404,
          notFound(app.id),
        );
      }
    }),
  "other-organization-app-answers-like-missing": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const organization = host.organization.id;
      const { session, apiKey } = yield* clients(host);
      const mine = yield* createApp(host, "Mine");
      const member = yield* (yield* host.member).http();
      const privatePath = appPath(organization, mine.id);
      yield* expectResponse(member, HttpClientRequest.get(privatePath), 403, forbidden);
      yield* expectResponse(member, HttpClientRequest.delete(privatePath), 403, forbidden);
      yield* expectResponse(
        member,
        HttpClientRequest.get(appPath(organization, missing)),
        404,
        notFound(missing),
      );
      yield* expectResponse(session, HttpClientRequest.get(privatePath), 200, { id: mine.id });

      const other = hostedProduct() === "cloud" ? yield* hostedTestHost : undefined;
      const theirs = other === undefined ? undefined : yield* createApp(other, "Theirs");
      const elsewhere = other?.organization.id ?? "an-organization-that-is-not-yours";
      for (const client of [session, apiKey]) {
        for (const app of [mine.id, missing, ...(theirs === undefined ? [] : [theirs.id])])
          yield* expectResponse(
            client,
            HttpClientRequest.get(appPath(elsewhere, app)),
            403,
            forbidden,
          );
        if (theirs === undefined) continue;
        const path = appPath(organization, theirs.id);
        yield* expectResponse(client, HttpClientRequest.get(path), 404, notFound(theirs.id));
        yield* expectResponse(client, HttpClientRequest.delete(path), 404, notFound(theirs.id));
      }

      if (other === undefined || theirs === undefined) return;
      const owner = yield* other.http();
      yield* expectResponse(owner, HttpClientRequest.get(appPath(elsewhere, theirs.id)), 200, {
        id: theirs.id,
      });
    }),
});
