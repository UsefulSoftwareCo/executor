import { createHash } from "node:crypto";
import { expect } from "@effect/vitest";
import type { Effect } from "effect";
import { origin, type startAuthHost } from "./auth-host.ts";

type AuthHost = Effect.Success<ReturnType<typeof startAuthHost>>;
type Browser = Pick<ReturnType<AuthHost["browser"]>, "send">;

const redirect = "http://127.0.0.1:7777/callback";
const verifier = "v".repeat(64);
const challenge = createHash("sha256").update(verifier).digest("base64url");
export const resource = `${origin}/mcp`;
export const json = async (response: Response): Promise<Record<string, string>> => response.json();

export const answerConsent = async (agent: Browser, member: Browser, organization: string) => {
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
    { "x-executor-organization": organization },
  );
  return { client, consent };
};

const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
export const answerDevice = async (agent: Browser, member: Browser, organization: string) => {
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
        resource,
      }),
    ),
  );
  return member.send(
    "POST",
    "/device/decide",
    { accept: true, user_code: started["user_code"] },
    { "x-executor-organization": organization },
  );
};

export const approveCode = async (host: AuthHost, agent: Browser, member: Browser) => {
  const { client, consent } = await answerConsent(agent, member, host.team);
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
