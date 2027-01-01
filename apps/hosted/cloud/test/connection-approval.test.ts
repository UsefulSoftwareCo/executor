import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { ApprovalMode, ConnectionId, grantSettingsHeader } from "@executor-js/mcp-auth";
import { Effect } from "effect";
import { authDatabaseHost } from "../testing/auth-database-host.ts";
import declarations from "./connection-approval.verifies.ts";

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
const connection = ConnectionId.make("toolkit");

tests(declarations, {
  "earlier-sign-ins-are-refused": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* authDatabaseHost;
        const person = yield* host.join("member");
        const [user] = yield* host.query<{ id: string }>(
          `select id from "user" where email = 'member@example.com'`,
        );
        yield* host.saveConnection(user?.id ?? "", connection, { apps: [] });
        const signedIn = yield* Effect.forEach(ApprovalMode.literals, (mode) =>
          Effect.gen(function* () {
            const client = host.browser();
            const { answer: registered } = yield* client("/oauth2/register", {
              client_name: `Device ${mode}`,
              token_endpoint_auth_method: "none",
              grant_types: [deviceGrant, "refresh_token"],
              scope: "mcp offline_access",
            });
            const client_id = String(registered["client_id"]);
            const { answer: asked } = yield* client(
              "/oauth2/device-authorization",
              new URLSearchParams({
                client_id,
                scope: "mcp offline_access",
                resource: `${host.origin}/mcp?connection=${connection}`,
              }),
            );
            const decided = yield* person(
              "/device/decide",
              { accept: true, user_code: asked["user_code"] },
              {
                "x-executor-organization": host.team,
                [grantSettingsHeader]: JSON.stringify({ mode }),
              },
            );
            expect(decided).toEqual({ status: 200, answer: { status: "approved" } });
            const { answer } = yield* client(
              "/oauth2/token",
              new URLSearchParams({
                grant_type: deviceGrant,
                client_id,
                device_code: String(asked["device_code"]),
              }),
            );
            return { mode, token: String(answer["access_token"]) };
          }),
        );
        const refusals = Effect.forEach(signedIn, ({ mode, token }) =>
          Effect.map(host.refusalOf(token), (refusal) => [mode, refusal] as const),
        );
        expect(yield* refusals).toEqual(ApprovalMode.literals.map((mode) => [mode, undefined]));
        yield* host.query(
          `update "mcpConnection" set policy = '{"apps":[],"approval":"browser"}' where id = $1`,
          [connection],
        );
        expect(yield* refusals).toEqual(
          ApprovalMode.literals.map((mode) => [mode, mode === "browser" ? undefined : "approval"]),
        );
      }),
    { runs: 1 },
  ),
});
