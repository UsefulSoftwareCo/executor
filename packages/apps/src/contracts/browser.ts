import { Schema } from "effect";

export interface BrowserSite {
  /** Public HTTPS page to open. Its origin is allowed automatically. */
  readonly url: string;
  /**
   * Other HTTPS origins the site needs, such as `https://api.example.com` or
   * `https://*.example-cdn.com`. `*` covers exactly one label. A shared suffix such as
   * `https://*.github.io` is refused at deploy. Only hosts on the same registrable domain as `url`
   * receive the profile's cookies in direct requests. Changing them keeps linked accounts.
   */
  readonly hosts?: readonly string[];
  /** Allow a renewable background Watcher for each linked profile. */
  readonly watchers?: boolean;
}

// external: RFC 6761 `.invalid` never resolves.
export const managedBrowserHost = "browser.executor.invalid";

const maxHosts = 24;
const publicOrigin =
  /^https:\/\/(?!.*\.localhost$)(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/u;

export const normalizeSite = (site: BrowserSite) => {
  const start = new URL(site.url);
  if (
    start.protocol !== "https:" ||
    start.hostname.includes("*") ||
    start.username ||
    start.password ||
    start.search ||
    start.hash ||
    start.port ||
    !/^[a-z0-9.-]+$/u.test(start.hostname) ||
    !start.hostname.includes(".") ||
    start.hostname.endsWith(".") ||
    start.hostname.endsWith(".localhost") ||
    /^[0-9.]+$/u.test(start.hostname)
  )
    throw new TypeError("Expected a public HTTPS start URL without credentials, query or fragment");
  const hosts = [...new Set(site.hosts ?? [])].filter((host) => host !== start.origin).sort();
  if (hosts.length > maxHosts || !hosts.every((host) => publicOrigin.test(host)))
    throw new TypeError(
      `Expected up to ${maxHosts} hosts such as https://api.example.com or https://*.example.com`,
    );
  const policy = {
    url: start.href,
    watchers: site.watchers === true,
    ...(hosts.length ? { hosts } : {}),
  };
  if (siteDeclaration(policy).length > 2048)
    throw new TypeError("Browser site declaration is too long");
  return policy;
};
export const siteDeclaration = (policy: BrowserPolicy) =>
  [policy.url, ...(policy.watchers ? ["watchers"] : []), ...(policy.hosts ?? [])].join(" ");

export const BrowserPolicy = Schema.Struct({
  url: Schema.String,
  watchers: Schema.Boolean,
  hosts: Schema.optionalKey(Schema.Array(Schema.String)),
}).check(
  Schema.makeFilter((value) => {
    try {
      const normalized = normalizeSite(value);
      return siteDeclaration(normalized) === siteDeclaration(value);
    } catch {
      return false;
    }
  }),
);
export type BrowserPolicy = typeof BrowserPolicy.Type;
