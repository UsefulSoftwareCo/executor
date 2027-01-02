import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { hostedProduct, hostedTestHost, signInMcpClient, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClientRequest as Request } from "effect/http";
import declarations from "./agent-name.verifies.ts";

tests(declarations, {
  "only-the-owner": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const session = yield* host.http();
      const anonymous = yield* host.http({ credential: "none" });
      const api = yield* host.api(HostedApi);
      const organization = OrganizationId.make(host.organization.id);
      const signIn = signInMcpClient(anonymous, session, {
        baseUrl: host.baseUrl,
        organization,
        resource: `${host.baseUrl}/mcp`,
      });
      const access = yield* signIn;
      const list = api.mcpConnections.agents({ params: { organization } });
      const [original] = yield* list;
      if (!original) return yield* Effect.die("missing agent after sign-in");
      const params = { organization, agent: original.id };
      const rename = (displayName: string | null) =>
        api.mcpConnections.renameAgent({ params, payload: { displayName } });
      const request = (displayName: string | null, team: string = organization) =>
        Request.bodyJsonUnsafe(
          Request.put(`/api/organizations/${team}/mcp-agents/${original.id}/name`),
          { displayName },
        );
      const label = "Desk".repeat(30);
      yield* rename(label);
      expect(yield* list).toEqual([{ ...original, displayName: label }]);
      for (const invalid of ["", "  ", "nul\0", "a".repeat(121)]) {
        expect((yield* session.execute(request(invalid))).status).toBe(400);
      }
      const member = yield* (yield* host.member).http();
      expect((yield* member.execute(request("Someone else"))).status).toBe(404);
      expect((yield* member.execute(request(null))).status).toBe(404);
      const key = request("Key").pipe(Request.bearerToken(host.administratorCredential));
      expect((yield* anonymous.execute(key)).status).toBe(401);
      if (hostedProduct() === "cloud") {
        const created = yield* session.execute(
          Request.bodyJsonUnsafe(Request.post("/api/auth/organization/create"), {
            name: "Another team",
            slug: `second-${host.organization.slug}`,
            keepCurrentActiveOrganization: true,
          }),
        );
        const other = yield* Schema.decodeUnknownEffect(Schema.Struct({ id: Schema.String }))(
          yield* created.json,
        );
        expect((yield* session.execute(request("Wrong team", other.id))).status).toBe(404);
      } else {
        expect((yield* session.execute(request("Wrong team", "another-team"))).status).toBe(403);
      }
      expect(yield* list).toEqual([{ ...original, displayName: label }]);
      expect(
        (yield* anonymous.execute(Request.get("/api/context").pipe(Request.bearerToken(access))))
          .status,
      ).toBe(200);
      yield* signIn;
      const both = yield* list;
      expect(both).toHaveLength(2);
      expect(both.find((agent) => agent.id === original.id)?.displayName).toBe(label);
      const fresh = both.find((agent) => agent.id !== original.id);
      expect(fresh?.name).toBe(original.name);
      expect(fresh?.displayName).toBeUndefined();
      yield* rename(null);
      expect((yield* list).find((agent) => agent.id === original.id)?.displayName).toBeUndefined();
      yield* api.mcpConnections.revokeAgent({ params });
      expect((yield* session.execute(request("Gone"))).status).toBe(404);
      expect(yield* list).toEqual([fresh]);
    }),
});
