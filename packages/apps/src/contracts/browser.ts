import { Schema } from "effect";
const wildcardPattern = /^https:\/\/\*\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;
const validWildcard = (value: string) =>
  value.length <= 261 && wildcardPattern.test(value) && !value.endsWith(".localhost");

export interface BrowserSite {
  /** Public HTTPS page to open. Its origin is allowed automatically. */
  readonly url: string;
  /** Additional HTTPS origins for resources, frames and viewer redirects. A leading *. matches one label. */
  readonly origins?: readonly string[];
  /** Allow a renewable background Watcher for each linked profile. */
  readonly watchers?: boolean;
}

export const normalizeSite = (site: BrowserSite) => {
  const start = new URL(site.url);
  const origins = [...new Set([start.origin, ...(site.origins ?? [])])].sort();
  if (
    start.protocol !== "https:" ||
    start.hostname.includes("*") ||
    start.username ||
    start.password ||
    start.search ||
    start.hash ||
    origins.length > 32 ||
    origins.some((value) => {
      if (validWildcard(value)) return false;
      const url = new URL(value);
      return (
        url.protocol !== "https:" ||
        url.origin !== value ||
        url.port ||
        !/^[a-z0-9.-]+$/u.test(url.hostname) ||
        !url.hostname.includes(".") ||
        url.hostname.endsWith(".") ||
        url.hostname.endsWith(".localhost") ||
        /^[0-9.]+$/u.test(url.hostname)
      );
    })
  )
    throw new TypeError(
      "Expected a public HTTPS start URL without credentials, query or fragment and public HTTPS origins",
    );
  const policy = {
    url: start.href,
    origins: origins.filter((origin) => origin !== start.origin),
    watchers: site.watchers === true,
  };
  if (siteDeclaration(policy).length > 2048)
    throw new TypeError("Browser site declaration is too long");
  return policy;
};
export const siteDeclaration = (policy: BrowserPolicy) =>
  [policy.url, ...(policy.watchers ? ["watchers"] : []), ...policy.origins].join(" ");

export const BrowserPolicy = Schema.Struct({
  url: Schema.String,
  origins: Schema.Array(Schema.String),
  watchers: Schema.Boolean,
}).check(
  Schema.makeFilter((value) => {
    try {
      const normalized = normalizeSite(value);
      return (
        normalized.url === value.url &&
        JSON.stringify(normalized.origins) === JSON.stringify(value.origins)
      );
    } catch {
      return false;
    }
  }),
);
export type BrowserPolicy = typeof BrowserPolicy.Type;
