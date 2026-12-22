import type { BrowserViewerAction } from "../contracts/provider.ts";
import type { OwnerId } from "../contracts/shared.ts";
import type { ManagedBrowser } from "./managed-browser.ts";

const secretHeader = "x-executor-browser-secret";
const appHeader = "x-executor-app-id";

export type ViewerScope = (
  | { readonly organization: "local"; readonly user?: never }
  | { readonly organization: string; readonly user: string }
) & {
  readonly app: string;
  readonly site?: string | undefined;
  readonly profile?: string;
};

export const viewBrowser = async (
  browser: ManagedBrowser,
  scope: ViewerScope,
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
      [secretHeader]: browser.secret,
      "x-executor-organization": scope.organization,
      [appHeader]: scope.app,
      ...(scope.site ? { "x-executor-browser-site": scope.site } : {}),
      ...(scope.profile ? { "x-executor-browser-profile": scope.profile } : {}),
      ...(scope.user !== undefined ? { "x-executor-viewer-user": scope.user } : {}),
      "x-executor-viewer-owner": owner,
      "x-executor-viewer-action": action,
    },
  });
  const media = response.headers.get("content-type");
  const streamed =
    response.ok &&
    action === "stream" &&
    (media === "application/x-ndjson" || media === "application/vnd.executor.video");
  if (!response.ok) await response.body?.cancel();
  const answered = streamed ? response.body : response.ok ? await response.text() : null;
  return new Response(answered, {
    status: response.ok ? 200 : response.status,
    headers: {
      ...(response.ok ? { "content-type": streamed ? media : "application/json" } : {}),
      "cache-control": streamed ? "no-store, no-transform" : "no-store",
      "x-content-type-options": "nosniff",
    },
  });
};

export const eraseBrowserData = async (
  browser: ManagedBrowser,
  { id, owner }: { readonly id: string; readonly owner: OwnerId },
  signal: AbortSignal,
) => {
  const organization = id === owner && owner.startsWith("organization:");
  const response = await fetch(new URL("/erase", browser.url), {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      "content-type": "application/json",
      [secretHeader]: browser.secret,
      "x-executor-organization": owner.replace(/^organization:/u, ""),
    },
    body: JSON.stringify(
      organization ? { scope: "organization" } : { scope: "account", account: id },
    ),
  });
  await response.body?.cancel();
  if (response.status !== 204) throw new Error("Browser erasure unavailable");
};

const forwardedHeaders = [
  "authorization",
  "accept",
  "content-type",
  "mcp-session-id",
  "mcp-protocol-version",
];
const returnedHeaders = ["content-type", "mcp-session-id", "mcp-protocol-version", "cache-control"];

const answer = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers });

export const relayManagedBrowser = async (
  request: Request,
  context: {
    readonly app: string;
    readonly profile?: string;
    readonly site?: string;
    readonly owner?: string;
    readonly browser: ManagedBrowser;
    readonly send: (request: Request) => Promise<Response>;
  },
): Promise<Response> => {
  const url = new URL(request.url);
  if (url.protocol !== "https:" || url.port || url.pathname !== "/mcp" || url.search)
    return answer(404);
  if (request.method.toUpperCase() !== "POST") return answer(405, { allow: "POST" });
  const headers = new Headers();
  for (const name of forwardedHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set(secretHeader, context.browser.secret);
  headers.set(appHeader, context.app);
  if (context.profile) headers.set("x-executor-browser-profile", context.profile);
  if (context.site && context.owner) {
    headers.set("x-executor-browser-site", context.site);
    headers.set("x-executor-organization", context.owner.replace(/^organization:/u, ""));
  }
  const response = await context.send(
    new Request(context.browser.url, {
      method: "POST",
      headers,
      body: request.body,
      redirect: "manual",
      signal: request.signal,
      ...(request.body === null ? {} : { duplex: "half" }),
    }),
  );
  if (response.status === 101 || (response.status >= 300 && response.status < 400)) {
    await response.body?.cancel();
    return answer(502);
  }
  const returned = new Headers();
  for (const name of returnedHeaders) {
    const value = response.headers.get(name);
    if (value !== null) returned.set(name, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: returned,
  });
};
