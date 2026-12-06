import { expect } from "@effect/vitest";
import { hostedTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import declarations from "./missing-app.verifies.ts";

const statusAndTag = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.gen(function* () {
    const body = yield* response.text;
    const tag = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Struct({ _tag: Schema.String })),
    )(body);
    return { status: response.status, tag: tag._tag };
  });

tests(declarations, {
  "missing-app-answers-not-found": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const api = yield* host.api(HostedApi);
      const organization = host.organization.id;
      const session = yield* host.http();
      const anonymous = yield* host.http({ credential: "none" });
      const apiKey = anonymous.pipe(
        HttpClient.mapRequest(
          HttpClientRequest.bearerToken(Redacted.value(host.administratorCredential)),
        ),
      );
      const missing = "app_missing";
      const slug = "my-app";
      const appPath = (app: string) => `/api/organizations/${organization}/apps/${app}`;

      expect(
        yield* statusAndTag(yield* session.execute(HttpClientRequest.get(appPath(missing)))),
      ).toEqual({ status: 404, tag: "AppNotFound" });
      expect(
        yield* statusAndTag(yield* apiKey.execute(HttpClientRequest.get(appPath(missing)))),
      ).toEqual({ status: 404, tag: "AppNotFound" });

      expect(
        yield* statusAndTag(yield* session.execute(HttpClientRequest.get(appPath(slug)))),
      ).toEqual({ status: 400, tag: "RequestInvalid" });
      expect(
        yield* statusAndTag(yield* apiKey.execute(HttpClientRequest.get(appPath(slug)))),
      ).toEqual({ status: 400, tag: "RequestInvalid" });

      expect(
        yield* statusAndTag(yield* session.execute(HttpClientRequest.delete(appPath(missing)))),
      ).toEqual({ status: 404, tag: "AppNotFound" });

      const release = yield* api.framework.release({ params: { organization } });
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: {
          name: "Missing",
          files: [
            {
              path: "index.ts",
              content: `import { defineApp } from "apps";\nexport default defineApp({}, {});\n`,
            },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "missing",
                type: "module",
                dependencies: { apps: release.version },
              }),
            },
          ],
        },
      });
      expect((yield* session.execute(HttpClientRequest.delete(appPath(app.id)))).status).toBe(200);
      expect(
        yield* statusAndTag(yield* session.execute(HttpClientRequest.get(appPath(app.id)))),
      ).toEqual({ status: 404, tag: "AppNotFound" });
    }),
});
