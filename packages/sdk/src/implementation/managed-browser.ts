import { managedBrowserHost } from "apps/contracts";
import { parseUrl } from "@executor-js/utils/url";
import { Config, Effect, Option, Redacted, Result } from "effect";
import { isLoopbackHostname } from "@executor-js/utils/url-policy";

export const managedBrowserSecretHeader = "x-executor-browser-secret";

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
  if (endpoint.hostname === managedBrowserHost)
    return Result.fail("EXECUTOR_BROWSER_URL must be the browser service's own address.");
  if (secret.length < minimumSecretLength || secret.trim() !== secret)
    return Result.fail(
      `EXECUTOR_BROWSER_SECRET must be at least ${minimumSecretLength} characters with no surrounding spaces.`,
    );
  return Result.succeed({ url: endpoint.href, secret });
};

export const configuredManagedBrowser = (options: { readonly allowLoopbackHttp: boolean }) =>
  Effect.gen(function* () {
    const url = yield* Config.String("EXECUTOR_BROWSER_URL").pipe(Config.option);
    const secret = yield* Config.Redacted("EXECUTOR_BROWSER_SECRET").pipe(Config.option);
    return managedBrowserSettings(
      Option.getOrUndefined(url),
      Option.getOrUndefined(Option.map(secret, Redacted.value)),
      options,
    );
  });

export const forManagedBrowser = (url: URL) => url.hostname === managedBrowserHost;

export const browserService = () => import("./browser-service.ts");
