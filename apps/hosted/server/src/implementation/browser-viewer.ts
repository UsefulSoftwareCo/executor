import { Effect } from "effect";
import { HttpServerResponse } from "effect/http";

export interface ViewerSettings {
  readonly url: string;
  readonly secret: string;
}

interface Scope {
  readonly organization: string;
  readonly user: string;
  readonly app: string;
  readonly site?: string | undefined;
  readonly profile?: string;
}

const forward = async (
  browser: ViewerSettings,
  scope: Scope,
  action: string,
  session: string,
  body: string,
  signal: AbortSignal,
) => {
  const encode = (input: string) => new TextEncoder().encode(input);
  const key = await crypto.subtle.importKey(
    "raw",
    encode(browser.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    encode(JSON.stringify([scope.organization, scope.user, scope.app, session])),
  );
  const owner = Array.from(new Uint8Array(signed), (n) => n.toString(16).padStart(2, "0")).join("");
  const response = await fetch(new URL("/viewer", browser.url), {
    method: "POST",
    redirect: "error",
    body,
    signal,
    headers: {
      "content-type": "application/json",
      "x-executor-browser-secret": browser.secret,
      "x-executor-organization": scope.organization,
      "x-executor-app-id": scope.app,
      ...(scope.site ? { "x-executor-browser-site": scope.site } : {}),
      ...(scope.profile ? { "x-executor-browser-profile": scope.profile } : {}),
      "x-executor-viewer-user": scope.user,
      "x-executor-viewer-owner": owner,
      "x-executor-viewer-action": action,
    },
  });
  const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (!response.ok) {
    await response.body?.cancel();
    return HttpServerResponse.empty({ status: response.status, headers });
  }
  if (action === "stream" && response.headers.get("content-type") === "application/x-ndjson")
    return HttpServerResponse.fromWeb(
      new Response(response.body, {
        headers: {
          "content-type": "application/x-ndjson",
          "cache-control": "no-store, no-transform",
          "x-content-type-options": "nosniff",
        },
      }),
    );
  return HttpServerResponse.text(await response.text(), {
    headers,
    contentType: "application/json",
  });
};
export const viewerRequest = (
  browser: ViewerSettings,
  scope: Scope,
  action: string,
  session: string,
  body: string,
) =>
  Effect.tryPromise((signal) => forward(browser, scope, action, session, body, signal)).pipe(
    Effect.timeout(action === "available" ? "3 seconds" : "30 seconds"),
    Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 })),
  );
