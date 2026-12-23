import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { approveCode, json, resource } from "../testing/agent-sign-in.ts";
import { startAuthHost } from "../testing/auth-host.ts";
import declarations from "./approved-codes.verifies.ts";

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";

tests(declarations, {
  "need-a-current-member": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* startAuthHost("off");
        const agent = host.browser();
        const approveDevice = async (member: { readonly send: typeof agent.send }) => {
          const registered = await json(
            await agent.send("POST", "/oauth2/register", {
              client_name: "Device",
              token_endpoint_auth_method: "none",
              grant_types: [deviceGrant, "refresh_token"],
              scope: "mcp offline_access",
            }),
          );
          const client = registered["client_id"] ?? "";
          const started = await json(
            await agent.send(
              "POST",
              "/oauth2/device-authorization",
              new URLSearchParams({ client_id: client, scope: "mcp offline_access", resource }),
            ),
          );
          const decided = await member.send(
            "POST",
            "/device/decide",
            { accept: true, user_code: started["user_code"] },
            { "x-executor-organization": host.team },
          );
          expect(decided.status, await decided.clone().text()).toBe(200);
          return new URLSearchParams({
            grant_type: deviceGrant,
            client_id: client,
            device_code: started["device_code"] ?? "",
          });
        };
        const exchange = (form: URLSearchParams) => agent.send("POST", "/oauth2/token", form);
        const issued = () =>
          (host.tables["oauthAccessToken"] ?? []).length +
          (host.tables["oauthRefreshToken"] ?? []).length;

        const member = yield* Effect.promise(() => host.person("member"));
        const row = yield* Effect.promise(() => host.join(member.id, "member"));
        const approveInBrowser = (person: { readonly send: typeof agent.send }) =>
          approveCode(host, agent, person);
        for (const approve of [approveInBrowser, approveDevice]) {
          const form = yield* Effect.promise(() => approve(member));
          const response = yield* Effect.promise(() => exchange(form));
          expect(response.status, yield* Effect.promise(() => response.clone().text())).toBe(200);
        }
        const before = issued();
        expect(before).toBe(4);
        const waiting = [
          yield* Effect.promise(() => approveInBrowser(member)),
          yield* Effect.promise(() => approveDevice(member)),
        ];
        const removed = yield* Effect.promise(() =>
          host.owner.send("POST", "/organization/remove-member", {
            memberIdOrEmail: String(row["id"]),
            organizationId: host.team,
          }),
        );
        expect(removed.status).toBe(200);
        for (const form of waiting) {
          const response = yield* Effect.promise(() => exchange(form));
          expect(response.status).toBe(400);
          expect(yield* Effect.promise(() => response.json())).toMatchObject({
            error: "invalid_grant",
          });
        }
        expect(issued()).toBe(before);
      }),
    { runs: 1 },
  ),
  "refresh-for-current-members": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* startAuthHost("off");
        const agent = host.browser();
        const member = yield* Effect.promise(() => host.person("member"));
        const row = yield* Effect.promise(() => host.join(member.id, "member"));
        const form = yield* Effect.promise(() => approveCode(host, agent, member));
        const refresh = (token: string) =>
          agent.send(
            "POST",
            "/oauth2/token",
            new URLSearchParams({
              grant_type: "refresh_token",
              client_id: form.get("client_id") ?? "",
              refresh_token: token,
              resource,
            }),
          );
        const first = yield* Effect.promise(async () =>
          json(await agent.send("POST", "/oauth2/token", form)),
        );
        const renewed = yield* Effect.promise(() => refresh(first["refresh_token"] ?? ""));
        expect(renewed.status).toBe(200);
        const second = yield* Effect.promise(() => json(renewed));
        const stored = () => (host.tables["oauthAccessToken"] ?? []).length;
        const before = stored();
        const removed = yield* Effect.promise(() =>
          host.owner.send("POST", "/organization/remove-member", {
            memberIdOrEmail: String(row["id"]),
            organizationId: host.team,
          }),
        );
        expect(removed.status).toBe(200);
        for (const token of [second["refresh_token"] ?? "", first["refresh_token"] ?? ""]) {
          const answer = yield* Effect.promise(() => refresh(token));
          expect(answer.status).toBe(400);
          expect(yield* Effect.promise(() => answer.json())).toMatchObject({
            error: "invalid_grant",
          });
        }
        expect(stored()).toBe(before);
      }),
    { runs: 1 },
  ),
});
