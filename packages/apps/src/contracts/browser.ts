import { Schema } from "effect";

export interface BrowserSite {
  /** Public HTTPS page to open. Its origin is allowed automatically. */
  readonly url: string;
  /** Allow a renewable background Watcher for each linked profile. */
  readonly watchers?: boolean;
}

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
  const policy = {
    url: start.href,
    watchers: site.watchers === true,
  };
  if (siteDeclaration(policy).length > 2048)
    throw new TypeError("Browser site declaration is too long");
  return policy;
};
export const siteDeclaration = (policy: BrowserPolicy) =>
  [policy.url, ...(policy.watchers ? ["watchers"] : [])].join(" ");

export const BrowserPolicy = Schema.Struct({
  url: Schema.String,
  watchers: Schema.Boolean,
}).check(
  Schema.makeFilter((value) => {
    try {
      const normalized = normalizeSite(value);
      return normalized.url === value.url;
    } catch {
      return false;
    }
  }),
);
export type BrowserPolicy = typeof BrowserPolicy.Type;
