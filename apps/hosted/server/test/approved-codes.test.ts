import { createHash } from "node:crypto";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { origin, startAuthHost } from "../testing/auth-host.ts";
import declarations from "./approved-codes.verifies.ts";

const redirect = "http://127.0.0.1:7777/callback";
const verifier = "v".repeat(64);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
const resource = `${origin}/mcp`;

tests(declarations, {
  "need-a-current-member": property(
    {},
    () =>
      Effect.gen(function* () {
        const host = yield* startAuthHost("off");
        const agent = host.browser();
        const json = async (response: Response): Promise<Record<string, string>> => response.json();
        const approveCode = async (member: { readonly send: typeof agent.send }) => {
          const registered = await json(
            await agent.send("POST", "/oauth2/register", {
              client_name: "Agent",
              redirect_uris: [redirect],
              token_endpoint_auth_method: "none",
              grant_types: ["authorization_code", "refresh_token"],
              scope: "mcp offline_access",
            }),
          );
          const client = registered["client_id"] ?? "";
          const query = new URLSearchParams({
            client_id: client,
            redirect_uri: redirect,
            response_type: "code",
            scope: "mcp offline_access",
            state: "state",
            resource,
            code_challenge: challenge,
            code_challenge_method: "S256",
          });
          const asked = await member.send("GET", `/oauth2/authorize?${query}`);
          const page = new URL(asked.headers.get("location") ?? "", origin);
          const consent = await member.send(
            "POST",
            "/oauth2/consent",
            { accept: true, oauth_query: page.searchParams.toString() },
            { "x-executor-organization": host.team },
          );
          expect(consent.status, await consent.clone().text()).toBe(200);
          const answered = await json(consent);
          const code = new URL(answered["url"] ?? "").searchParams.get("code") ?? "";
          expect(code).not.toBe("");
          return new URLSearchParams({
            grant_type: "authorization_code",
            client_id: client,
            code,
            redirect_uri: redirect,
            code_verifier: verifier,
            resource,
          });
        };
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
        for (const approve of [approveCode, approveDevice]) {
          const form = yield* Effect.promise(() => approve(member));
          const response = yield* Effect.promise(() => exchange(form));
          expect(response.status, yield* Effect.promise(() => response.clone().text())).toBe(200);
        }
        const before = issued();
        expect(before).toBe(4);
        const waiting = [
          yield* Effect.promise(() => approveCode(member)),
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
});
