import { createHash } from "node:crypto";
import { expect } from "@effect/vitest";
import { grantSettingsHeader, type GrantSettings } from "@executor-js/mcp-auth/grants";
import type { Effect } from "effect";
import { origin, type startAuthHost } from "./auth-host.ts";

type AuthHost = Effect.Success<ReturnType<typeof startAuthHost>>;
type Browser = Pick<ReturnType<AuthHost["browser"]>, "send">;

const redirect = "http://127.0.0.1:7777/callback";
const verifier = "v".repeat(64);
const challenge = createHash("sha256").update(verifier).digest("base64url");
export const resource = `${origin}/mcp`;
export const json = async (response: Response): Promise<Record<string, string>> => response.json();

export interface AskedAccess {
  readonly resource?: string;
  readonly settings?: GrantSettings;
}
const decisionHeaders = (organization: string, access: AskedAccess) => ({
  "x-executor-organization": organization,
  ...(access.settings === undefined
    ? {}
    : { [grantSettingsHeader]: JSON.stringify(access.settings) }),
});

export const answerConsent = async (
  agent: Browser,
  member: Browser,
  organization: string,
  access: AskedAccess = {},
) => {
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
    resource: access.resource ?? resource,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  const asked = await member.send("GET", `/oauth2/authorize?${query}`);
  const page = new URL(asked.headers.get("location") ?? "", origin);
  const consent = await member.send(
    "POST",
    "/oauth2/consent",
    { accept: true, oauth_query: page.searchParams.toString() },
    decisionHeaders(organization, access),
  );
  return { client, consent };
};

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
export const answerDevice = async (
  agent: Browser,
  member: Browser,
  organization: string,
  access: AskedAccess = {},
) => {
  const registered = await json(
    await agent.send("POST", "/oauth2/register", {
      client_name: "Device",
      token_endpoint_auth_method: "none",
      grant_types: [deviceGrant, "refresh_token"],
      scope: "mcp offline_access",
    }),
  );
  const started = await json(
    await agent.send(
      "POST",
      "/oauth2/device-authorization",
      new URLSearchParams({
        client_id: registered["client_id"] ?? "",
        scope: "mcp offline_access",
        resource: access.resource ?? resource,
      }),
    ),
  );
  return member.send(
    "POST",
    "/device/decide",
    { accept: true, user_code: started["user_code"] },
    decisionHeaders(organization, access),
  );
};

export const approveCode = async (
  host: AuthHost,
  agent: Browser,
  member: Browser,
  access: AskedAccess = {},
) => {
  const { client, consent } = await answerConsent(agent, member, host.team, access);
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
    resource: access.resource ?? resource,
  });
};
