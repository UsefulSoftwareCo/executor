import { parseUrl } from "@executor-js/utils/url";
import { Result } from "effect";
import { isLoopbackHostname } from "@executor-js/utils/url-policy";

// RFC 6761: `.invalid` never resolves.
const managedBrowserOrigin = "https://browser.executor.invalid";
const managedBrowserPath = "/mcp";
export const managedBrowserSecretHeader = "x-executor-browser-secret";
const managedBrowserAppHeader = "x-executor-app-id";

export interface ManagedBrowser {
  readonly url: string;
  readonly secret: string;
}

const minimumSecretLength = 32;

export const managedBrowserSettings = (
  url: string | undefined,
  secret: string | undefined,
  options: { readonly allowLoopbackHttp: boolean },
): Result.Result<ManagedBrowser | undefined, string> => {
  if (url === undefined && secret === undefined) return Result.succeed(undefined);
  if (url === undefined || secret === undefined)
    return Result.fail("Set both EXECUTOR_BROWSER_URL and EXECUTOR_BROWSER_SECRET, or neither.");
  const endpoint = parseUrl(url);
  if (endpoint === null) return Result.fail("EXECUTOR_BROWSER_URL is not a URL.");
  if (endpoint.username !== "" || endpoint.password !== "" || endpoint.hash !== "")
    return Result.fail("EXECUTOR_BROWSER_URL must not include credentials or a fragment.");
  const secure =
    endpoint.protocol === "https:" ||
    (endpoint.protocol === "http:" &&
      options.allowLoopbackHttp &&
      isLoopbackHostname(endpoint.hostname));
  if (!secure)
    return Result.fail(
      options.allowLoopbackHttp
        ? "EXECUTOR_BROWSER_URL must be HTTPS, or HTTP to a loopback address."
        : "EXECUTOR_BROWSER_URL must be HTTPS.",
    );
  if (endpoint.origin === managedBrowserOrigin)
    return Result.fail("EXECUTOR_BROWSER_URL must be the browser service's own address.");
  if (secret.length < minimumSecretLength || secret.trim() !== secret)
    return Result.fail(
      `EXECUTOR_BROWSER_SECRET must be at least ${minimumSecretLength} characters with no surrounding spaces.`,
    );
  return Result.succeed({ url: endpoint.href, secret });
};

export const forManagedBrowser = (url: URL) =>
  url.hostname === new URL(managedBrowserOrigin).hostname;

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
  if (url.origin !== managedBrowserOrigin || url.pathname !== managedBrowserPath || url.search)
    return answer(404);
  if (request.method.toUpperCase() !== "POST") return answer(405, { allow: "POST" });
  const headers = new Headers();
  for (const name of forwardedHeaders) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  headers.set(managedBrowserSecretHeader, context.browser.secret);
  headers.set(managedBrowserAppHeader, context.app);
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
