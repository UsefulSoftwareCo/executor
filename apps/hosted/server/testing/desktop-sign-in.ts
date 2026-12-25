import { createHash, randomBytes } from "node:crypto";
import { expect } from "@effect/vitest";
import type { Effect } from "effect";
import {
  desktopLinkCookieName,
  desktopLinkHeader,
  desktopLinkHeaderValue,
} from "../src/contracts/desktop-sessions.ts";
import { json } from "./agent-sign-in.ts";
import { origin, type startAuthHost } from "./auth-host.ts";

type AuthHost = Effect.Success<ReturnType<typeof startAuthHost>>;
type Browser = Pick<ReturnType<AuthHost["browser"]>, "send">;

const redirect = "http://127.0.0.1:7777/callback";
const scope = "desktop offline_access";
const resource = `${origin}/api/desktop`;
const sha256 = (value: string) => createHash("sha256").update(value);

export const openDesktopWindow = async (
  host: AuthHost,
  person: Browser,
  organization: string,
): Promise<Browser> => {
  const desktop = host.browser();
  const registered = await json(
    await desktop.send("POST", "/oauth2/register", {
      client_name: "Desktop",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      scope,
    }),
  );
  const client = registered["client_id"] ?? "";
  const verifier = randomBytes(32).toString("base64url");
  const asked = await person.send(
    "GET",
    `/oauth2/authorize?${new URLSearchParams({
      client_id: client,
      redirect_uri: redirect,
      response_type: "code",
      scope,
      state: "state",
      resource,
      code_challenge: sha256(verifier).digest("base64url"),
      code_challenge_method: "S256",
    })}`,
  );
  const page = new URL(asked.headers.get("location") ?? "", origin);
  const consent = await person.send(
    "POST",
    "/oauth2/consent",
    { accept: true, oauth_query: page.searchParams.toString() },
    { "x-executor-organization": organization },
  );
  expect(consent.status, await consent.clone().text()).toBe(200);
  const code = new URL((await json(consent))["url"] ?? "").searchParams.get("code") ?? "";
  const token = await desktop.send(
    "POST",
    "/oauth2/token",
    new URLSearchParams({
      grant_type: "authorization_code",
      client_id: client,
      code,
      redirect_uri: redirect,
      code_verifier: verifier,
      resource,
    }),
  );
  expect(token.status, await token.clone().text()).toBe(200);
  const binding = randomBytes(32).toString("base64url");
  const minted = await desktop.send(
    "POST",
    "/desktop/session-link",
    { binding: sha256(binding).digest("hex") },
    { authorization: `Bearer ${(await json(token))["access_token"]}` },
  );
  expect(minted.status, await minted.clone().text()).toBe(200);
  const link = new URL((await json(minted))["url"] ?? "");
  const window = host.browser();
  const opened = await window.send("GET", `/desktop/session${link.search}`, undefined, {
    cookie: `${desktopLinkCookieName(origin)}=${binding}`,
    [desktopLinkHeader]: desktopLinkHeaderValue,
  });
  expect(new URL(opened.headers.get("location") ?? "").pathname).toBe("/");
  return window;
};
