import { Effect, Schema } from "effect";
import { createHash, randomBytes } from "node:crypto";
import { Api, body, type Session } from "./api.ts";

const volatileHeaders = new Set([
  "date",
  "x-request-id",
  "cf-ray",
  "traceparent",
  "server-timing",
  "report-to",
]);

export const authorizeAnswer = (session: Session, resource: string, mask: string) =>
  Effect.gen(function* () {
    const api = yield* Api;
    const redirect = "http://127.0.0.1:9/callback";
    const registered = yield* api.request(
      yield* api.session(),
      "POST",
      "/api/auth/oauth2/register",
      {
        client_name: "Authorize answer client",
        redirect_uris: [redirect],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      },
    );
    const { client_id: clientId } = yield* body(
      Schema.Struct({ client_id: Schema.String }),
      registered,
    );
    const state = randomBytes(16).toString("hex");
    const challenge = createHash("sha256").update(randomBytes(32)).digest("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: "S256",
      scope: "mcp offline_access",
      resource,
      state,
    });
    const started = performance.now();
    const answer = yield* api.request(
      session,
      "GET",
      `/api/auth/oauth2/authorize?${query.toString()}`,
      undefined,
      { accept: "application/json" },
    );
    const ms = performance.now() - started;
    const masked = (text: string) =>
      text
        .split(mask)
        .join("<slug>")
        .split(state)
        .join("<state>")
        .split(clientId)
        .join("<client>")
        .split(challenge)
        .join("<challenge>")
        .replace(/\b(ba_iat|exp)=\d+/gu, "$1=<time>")
        .replace(/\bsig=[^&"\\]+/gu, "sig=<signature>");
    const location =
      (answer.body as { readonly url?: unknown } | null)?.url ?? answer.headers?.["location"];
    return {
      error:
        typeof location === "string"
          ? new URL(location, "http://authorize.invalid").searchParams.get("error")
          : null,
      status: answer.status,
      body: masked(JSON.stringify(answer.body)),
      headers: Object.fromEntries(
        Object.entries(answer.headers ?? {})
          .filter(([name]) => !volatileHeaders.has(name.toLowerCase()))
          .map(([name, value]) => [name.toLowerCase(), masked(String(value))]),
      ),
      ms,
    };
  });

export const sameLengthSlug = (length: number) => {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  return Array.from(randomBytes(length), (byte) => letters[byte % letters.length]).join("");
};
