import { Effect, Option, Stream } from "effect";
import { HttpServerResponse, type HttpServerRequest } from "effect/http";
import type { AppRequirements } from "../contracts/apps.ts";
import { browserSite, isBrowserProfile, type BrowserViewerAction } from "../contracts/provider.ts";
import type { ManagedBrowser } from "./managed-browser.ts";

interface Link {
  readonly requirement: string;
  readonly id: string;
  readonly provider: string;
}

export const viewerProfile = (
  app: string,
  requirements: AppRequirements["accounts"],
  profile: string | undefined,
  links: readonly Link[],
) => {
  let shared = false;
  for (const [name, r] of Object.entries(requirements)) {
    if (r.scope !== "app" || r.cardinality !== "many" || !isBrowserProfile(app, r.definition))
      continue;
    shared = true;
    if (
      profile &&
      links.some((l) => l.id === profile && l.requirement === name && l.provider === r.provider)
    )
      return { profile, site: browserSite(r.definition) };
  }
  return shared || profile !== undefined ? undefined : {};
};

type Scope = (
  | { readonly organization: "local"; readonly user?: never }
  | { readonly organization: string; readonly user: string }
) & {
  readonly app: string;
  readonly site?: string | undefined;
  readonly profile?: string;
};

const forward = async (
  browser: ManagedBrowser,
  scope: Scope,
  action: typeof BrowserViewerAction.Type,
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
    encode(
      JSON.stringify(
        scope.user === undefined
          ? [scope.app, session]
          : [scope.organization, scope.user, scope.app, session],
      ),
    ),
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
      ...(scope.user !== undefined ? { "x-executor-viewer-user": scope.user } : {}),
      "x-executor-viewer-owner": owner,
      "x-executor-viewer-action": action,
    },
  });
  const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
  if (!response.ok) {
    await response.body?.cancel();
    return HttpServerResponse.empty({ status: response.status, headers });
  }
  const media = response.headers.get("content-type");
  if (
    action === "stream" &&
    (media === "application/x-ndjson" || media === "application/vnd.executor.video")
  )
    return HttpServerResponse.fromWeb(
      new Response(response.body, {
        headers: {
          "content-type": media,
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
  browser: ManagedBrowser,
  scope: Scope,
  action: typeof BrowserViewerAction.Type,
  session: string,
  request: HttpServerRequest.HttpServerRequest,
) =>
  Effect.gen(function* () {
    const limit = 128 * 1024;
    const bytes = yield* request.stream.pipe(
      Stream.runFoldEffect(
        () => ({ data: new Uint8Array(limit), length: 0 }),
        (current, chunk) => {
          const length = current.length + chunk.length;
          if (length > limit) return Effect.fail("too large");
          current.data.set(chunk, current.length);
          return Effect.succeed({ data: current.data, length });
        },
      ),
      Effect.option,
    );
    if (Option.isNone(bytes)) return HttpServerResponse.empty({ status: 413 });
    const body = new TextDecoder().decode(bytes.value.data.subarray(0, bytes.value.length));
    return yield* Effect.tryPromise((signal) =>
      forward(browser, scope, action, session, body, signal),
    ).pipe(
      Effect.timeout("30 seconds"),
      Effect.orElseSucceed(() =>
        HttpServerResponse.empty({ status: scope.user === undefined ? 502 : 503 }),
      ),
    );
  });
