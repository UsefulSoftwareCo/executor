import { expect } from "@effect/vitest";
import { conformance, hostedProduct, hostedTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./hosted-api-conformance.verifies.ts";

const seed = 20261126;
const product = hostedProduct();

tests(declarations, {
  "declared-responses-only": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const anonymous = yield* host.http({ credential: "none" });
      const api = yield* host.api(HostedApi);
      const organization = host.organization.id;
      const release = yield* api.framework.release({ params: { organization } });
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: {
          name: "Conformance",
          files: [
            {
              path: "index.ts",
              content: `import { defineApp } from "apps";\nexport default defineApp({}, {});\n`,
            },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "conformance",
                type: "module",
                dependencies: { apps: release.version },
              }),
            },
          ],
        },
      });
      const report = yield* conformance({
        api: HostedApi,
        seed,
        samples: 8,
        params: { organization },
        endpointParams: {
          "GET /api/organizations/:organization/apps/:app/history": { app: app.id },
        },
        callers: [
          { name: "owner session", client: yield* host.http() },
          {
            name: "API key",
            client: anonymous.pipe(
              HttpClient.mapRequest(
                HttpClientRequest.bearerToken(Redacted.value(host.administratorCredential)),
              ),
            ),
          },
          { name: "anonymous", client: anonymous },
          {
            name: "foreign origin",
            client: yield* host.http({ origin: "https://elsewhere.example" }),
          },
        ],
      });
      expect(
        report.undeclared.map(
          ({ endpoint, caller, status, body }) =>
            `${endpoint} ${caller} → ${status} ${host.normaliser.text(body).slice(0, 160)}`,
        ),
      ).toEqual([]);
      expect(
        Object.keys(report.outcomes)
          .map((endpoint) => `http ${product} ${endpoint}`)
          .toSorted(),
      ).toEqual(
        declarations.tests["declared-responses-only"].verifies
          .filter((endpoint) => endpoint.startsWith(`http ${product} `))
          .toSorted(),
      );
      yield* Effect.promise(() =>
        expect(
          JSON.stringify({ unsampled: report.unsampled, outcomes: report.outcomes }, null, 2),
        ).toMatchFileSnapshot(`./__snapshots__/${product}/hosted-api-conformance.txt`),
      );
    }),
});
