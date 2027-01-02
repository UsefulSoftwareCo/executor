import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { ConnectionId, grantSettingsHeader, type GrantSettings } from "@executor-js/mcp-auth";
import { Effect } from "effect";
import { authDatabaseHost } from "../testing/auth-database-host.ts";
import declarations from "./mcp-address-kind.verifies.ts";

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
const limited = ConnectionId.make("limited");
const second = ConnectionId.make("second");
const colleagues = ConnectionId.make("colleagues");

tests(declarations, {
  "recorded-without-a-name": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* authDatabaseHost;
        const member = yield* host.join("member");
        yield* host.join("colleague");
        const userOf = (name: string) =>
          Effect.map(
            host.query<{ id: string }>(`select id from "user" where email = $1`, [
              `${name}@example.com`,
            ]),
            ([user]) => user?.id ?? "",
          );
        yield* host.saveConnection(yield* userOf("member"), limited, { apps: [] });
        yield* host.saveConnection(yield* userOf("member"), second, { apps: [] });
        yield* host.saveConnection(yield* userOf("colleague"), colleagues, { apps: [] });
        const signIn = (path: string, settings: GrantSettings = {}) =>
          Effect.gen(function* () {
            const client = host.browser();
            const { answer: registered } = yield* client("/oauth2/register", {
              client_name: "Device",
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
                resource: `${host.origin}${path}`,
              }),
            );
            yield* member(
              "/device/decide",
              { accept: true, user_code: asked["user_code"] },
              {
                "x-executor-organization": host.team,
                [grantSettingsHeader]: JSON.stringify(settings),
              },
            );
            const { answer } = yield* client(
              "/oauth2/token",
              new URLSearchParams({
                grant_type: deviceGrant,
                client_id,
                device_code: String(asked["device_code"]),
              }),
            );
            return String(answer["access_token"]);
          });
        const everything = yield* signIn("/mcp");
        const kept = yield* signIn(`/mcp?connection=${limited}`);
        const consented = yield* signIn(`/mcp?connection=${limited}`, { access: { kind: "all" } });
        const kinds = {
          plain: yield* host.addressOf(everything),
          own: yield* host.addressOf(kept, limited),
          consented: yield* host.addressOf(consented, limited),
          unbound: yield* host.addressOf(everything, limited),
          other: yield* host.addressOf(kept, second),
          elsewhere: yield* host.addressOf(everything, colleagues),
          gone: yield* host.addressOf(everything, ConnectionId.make("never-made")),
        };
        expect(kinds).toEqual({
          ...Object.fromEntries(Object.keys(kinds).map((kind) => [kind, kind])),
          plain: undefined,
        });
      }),
    { runs: 1 },
  ),
});
