import { expect } from "@effect/vitest";
import { hostedTestHost, tests } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import declarations from "./archived-organization.verifies.ts";

const Created = Schema.Struct({ key: Schema.NonEmptyString });
const Started = Schema.Struct({
  user_code: Schema.NonEmptyString,
  device_code: Schema.NonEmptyString,
});
const Issued = Schema.Struct({ access_token: Schema.NonEmptyString });

const answered = (response: HttpClientResponse.HttpClientResponse) =>
  response.text.pipe(Effect.map((body) => ({ status: response.status, body })));

tests(declarations, {
  "refuses-agents-until-unarchived": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const organization = host.organization.id;
      const browser = yield* host.http();
      const agent = (yield* host.http({ credential: "none" })).pipe(
        HttpClient.mapRequest(
          HttpClientRequest.bearerToken(Redacted.value(host.administratorCredential)),
        ),
      );
      const connections = `/api/organizations/${organization}/mcp-connections`;
      const listConnections = (client: HttpClient.HttpClient) =>
        client.execute(HttpClientRequest.get(connections)).pipe(Effect.flatMap(answered));
      const agentClient = yield* host.http({ credential: "none", origin: null });
      const initialize = (token: string) =>
        agentClient
          .execute(
            HttpClientRequest.post("/mcp").pipe(
              HttpClientRequest.bearerToken(token),
              HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
              HttpClientRequest.bodyJsonUnsafe({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                  protocolVersion: "2025-03-26",
                  capabilities: {},
                  clientInfo: { name: "archive-test", version: "0.0.0" },
                },
              }),
            ),
          )
          .pipe(Effect.flatMap(answered));
      const createKey = browser
        .execute(
          HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/api/auth/api-key/create"), {
            name: "after archiving",
            metadata: { organization },
          }),
        )
        .pipe(Effect.flatMap(answered));
      const saveConnection = (id: string) =>
        browser
          .execute(
            HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(connections), {
              id,
              name: id,
              apps: [],
            }),
          )
          .pipe(Effect.flatMap(answered));
      const archiving = `/api/organizations/${organization}/archive`;
      const archive = browser
        .execute(HttpClientRequest.put(archiving))
        .pipe(Effect.flatMap(answered));
      const unarchive = browser
        .execute(HttpClientRequest.delete(archiving))
        .pipe(Effect.flatMap(answered));
      const anonymous = yield* host.http({ credential: "none" });
      const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
      const approveDevice = Effect.gen(function* () {
        const registered = yield* anonymous
          .execute(
            HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/api/auth/oauth2/register"), {
              client_name: "Archive test CLI",
              token_endpoint_auth_method: "none",
              grant_types: [deviceGrant, "refresh_token"],
              response_types: [],
              scope: "mcp offline_access",
            }),
          )
          .pipe(Effect.flatMap(answered));
        const clientId = Schema.decodeUnknownSync(
          Schema.fromJsonString(Schema.Struct({ client_id: Schema.NonEmptyString })),
        )(registered.body).client_id;
        const started = yield* anonymous
          .execute(
            HttpClientRequest.bodyUrlParams(
              HttpClientRequest.post("/api/auth/oauth2/device-authorization"),
              { client_id: clientId, scope: "mcp offline_access", resource: `${host.baseUrl}/mcp` },
            ),
          )
          .pipe(Effect.flatMap(answered));
        const { user_code: userCode, device_code: deviceCode } = Schema.decodeUnknownSync(
          Schema.fromJsonString(Started),
        )(started.body);
        const decided = yield* browser
          .execute(
            HttpClientRequest.bodyJsonUnsafe(
              HttpClientRequest.post("/api/auth/device/decide").pipe(
                HttpClientRequest.setHeader("x-executor-organization", organization),
              ),
              { user_code: userCode, accept: true },
            ),
          )
          .pipe(Effect.flatMap(answered));
        return { ...decided, clientId, deviceCode };
      });
      const issueToken = (approved: { readonly clientId: string; readonly deviceCode: string }) =>
        anonymous
          .execute(
            HttpClientRequest.bodyUrlParams(HttpClientRequest.post("/api/auth/oauth2/token"), {
              grant_type: deviceGrant,
              device_code: approved.deviceCode,
              client_id: approved.clientId,
            }),
          )
          .pipe(
            Effect.flatMap(answered),
            Effect.map(
              (issued) =>
                Schema.decodeUnknownSync(Schema.fromJsonString(Issued))(issued.body).access_token,
            ),
          );
      const mcpTools = Effect.scoped(host.mcp.pipe(Effect.flatMap((mcp) => mcp.listTools)));

      expect(yield* listConnections(agent)).toMatchObject({ status: 200 });
      expect(yield* mcpTools).not.toHaveLength(0);
      const approved = yield* approveDevice;
      expect(approved.status).toBe(200);
      const oauth = yield* issueToken(approved);
      expect(yield* initialize(oauth)).toMatchObject({ status: 200 });
      expect(yield* archive).toMatchObject({ status: 200 });

      const refused = yield* listConnections(agent);
      expect(refused.status).toBe(403);
      expect(refused.body).toContain("is archived");
      const oauthRefused = yield* initialize(oauth);
      expect(oauthRefused.status).toBe(403);
      expect(oauthRefused.body).toContain("is archived");
      expect(yield* listConnections(browser)).toMatchObject({ status: 200 });
      const key = yield* createKey;
      expect(key.status).toBe(403);
      expect(key.body).toContain("is archived");
      const saved = yield* saveConnection("while-archived");
      expect(saved.status).toBe(403);
      expect(saved.body).toContain("is archived");
      const device = yield* approveDevice;
      expect(device.status).toBe(403);
      expect(device.body).toContain("is archived");
      const mcp = yield* Effect.flip(mcpTools);
      expect(mcp._tag).toBe("McpCallFailed");
      expect(mcp.message).toContain("403");

      expect(yield* unarchive).toMatchObject({ status: 200 });

      expect(yield* listConnections(agent)).toMatchObject({ status: 200 });
      expect(yield* initialize(oauth)).toMatchObject({ status: 200 });
      expect(yield* mcpTools).not.toHaveLength(0);
      expect((yield* approveDevice).status).toBe(200);
      const created = yield* createKey;
      expect(created.status).toBe(200);
      expect(Schema.is(Created)(JSON.parse(created.body))).toBe(true);
      expect(yield* saveConnection("after-unarchiving")).toMatchObject({ status: 200 });
    }),
});
