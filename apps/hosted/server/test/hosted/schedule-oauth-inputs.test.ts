import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { hostedTestHost, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./schedule-oauth-inputs.verifies.ts";

const hosted = Effect.gen(function* () {
  const host = yield* hostedTestHost;
  const client = yield* host.http();
  const organization = OrganizationId.make(host.organization.id);
  const prefix = `/api/organizations/${organization}`;
  const refused = (request: Request.HttpClientRequest, field: string) =>
    Effect.gen(function* () {
      const response = yield* client.execute(request);
      expect(response.status, request.url).toBe(400);
      expect(yield* response.json).toMatchObject({
        _tag: "RequestInvalid",
        part: field === "clientId" ? "body" : "path",
        issues: [{ path: `$.${field}` }],
      });
    });
  return { host, organization, prefix, client, refused };
});

tests(declarations, {
  "schedule-parameters": () =>
    Effect.gen(function* () {
      const { prefix, client, refused } = yield* hosted;
      const schedules = `${prefix}/apps/app_missing/schedules`;
      for (const nul of ["%00", "a%00b"]) {
        const copy = `${schedules}/digest/copies/${nul}`;
        const approval = `${prefix}/scheduled-runs/${nul}/approval`;
        yield* refused(
          Request.bodyJsonUnsafe(Request.patch(`${schedules}/${nul}`), { enabled: false }),
          "name",
        );
        yield* refused(Request.post(`${schedules}/${nul}/run`), "name");
        yield* refused(Request.bodyJsonUnsafe(Request.patch(copy), { enabled: false }), "copy");
        yield* refused(Request.post(`${copy}/run`), "copy");
        yield* refused(Request.delete(copy), "copy");
        yield* refused(Request.get(approval), "run");
        yield* refused(
          Request.bodyJsonUnsafe(Request.post(approval), { response: { action: "decline" } }),
          "run",
        );
      }
      const unknown = yield* client.execute(
        Request.get(`${prefix}/scheduled-runs/run_unknown/approval`),
      );
      expect(unknown.status).toBe(200);
      expect(yield* unknown.json).toEqual({ status: "unavailable" });
    }),
  "oauth-client-id": () =>
    Effect.gen(function* () {
      const { host, organization, prefix, refused } = yield* hosted;
      const api = yield* host.api(HostedApi);
      const path = `${prefix}/oauth-clients`;
      const issuer = "https://issuer.invalid/";
      const params = { organization };
      const listed = api.oauthClients.list({ params }).pipe(Effect.map(({ clients }) => clients));
      const before = yield* listed;
      for (const clientId of ["\0", "a\0b"])
        yield* refused(
          Request.bodyJsonUnsafe(Request.post(path), { issuer, clientId }),
          "clientId",
        );
      expect(yield* listed).toEqual(before);
      const created = yield* api.oauthClients.register({
        params,
        payload: { issuer, clientId: "valid" },
      });
      const client = created.client.id;
      const revision = created.access.revision;
      for (const clientId of ["\0", "a\0b"])
        yield* refused(
          Request.bodyJsonUnsafe(Request.patch(`${path}/${client}`), { revision, clientId }),
          "clientId",
        );
      expect(yield* listed).toContainEqual(created);
      const edited = yield* api.oauthClients.update({
        params: { organization, client },
        payload: { clientId: "renamed", revision },
      });
      expect(edited.client.clientId).toBe("renamed");
      expect(edited.access.revision).not.toBe(revision);
    }),
});
