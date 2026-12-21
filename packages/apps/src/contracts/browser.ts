import { Schema } from "effect";
const wildcardPattern = /^https:\/\/\*\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;
const validWildcard = (value: string) =>
  value.length <= 261 && wildcardPattern.test(value) && !value.endsWith(".localhost");
const validImageOrigin = (value: string) => validWildcard(value) && value.split(".").length >= 4;

export interface BrowserSite {
  /** Public HTTPS page to open. Its origin is allowed automatically. */
  readonly startUrl: string;
  /** Additional HTTPS origins for resources, frames and viewer redirects. A leading *. matches one label. */
  readonly origins?: readonly string[];
  /** @deprecated Legacy image-only policy. Credential-free raster images from a single wildcard label under a CDN, e.g. https://*.cdn.example.com. */
  readonly imageOrigins?: readonly string[];
  /** Allow a renewable background Watcher for each linked profile. */
  readonly watchers?: boolean;
  /** @deprecated Omitting both legacy options enables frames, dedicated workers and secure WebSockets. */
  readonly realtime?: boolean;
}

export const normalizeSite = (site: BrowserSite) => {
  const start = new URL(site.startUrl);
  const web = site.realtime === undefined && site.imageOrigins === undefined;
  const images = [...new Set(site.imageOrigins ?? [])].sort();
  if (!images.every(validImageOrigin))
    throw new TypeError("Expected image origins like https://*.cdn.example.com");
  const origins = [...new Set([start.origin, ...(site.origins ?? [])])].sort();
  if (
    start.protocol !== "https:" ||
    start.hostname.includes("*") ||
    start.username ||
    start.password ||
    start.search ||
    start.hash ||
    origins.length + images.length > 32 ||
    origins.some((value) => {
      if (web && validWildcard(value)) return false;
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
    startUrl: start.href,
    origins: origins.filter((origin) => origin !== start.origin),
    imageOrigins: images,
    ...(web ? { web: true as const } : {}),
    realtime: web || site.realtime === true,
    watchers: site.watchers === true,
  };
  if (siteDeclaration(policy).length > 2048)
    throw new TypeError("Browser site declaration is too long");
  return policy;
};
export const siteDeclaration = (policy: BrowserPolicy) =>
  [
    "Browse",
    policy.startUrl,
    policy.web ? "web" : policy.realtime ? "realtime" : "standard",
    ...(policy.watchers ? ["watchers"] : []),
    ...policy.origins,
    ...policy.imageOrigins.map((origin) => "image:" + origin),
  ].join(" ");

export const BrowserPolicy = Schema.Struct({
  startUrl: Schema.String,
  origins: Schema.Array(Schema.String),
  imageOrigins: Schema.Array(Schema.String),
  realtime: Schema.Boolean,
  web: Schema.optionalKey(Schema.Literal(true)),
  watchers: Schema.Boolean,
}).check(
  Schema.makeFilter((value) => {
    try {
      if (value.web && (!value.realtime || value.imageOrigins.length)) return false;
      const normalized = normalizeSite(
        value.web
          ? { startUrl: value.startUrl, origins: value.origins, watchers: value.watchers }
          : value,
      );
      return (
        normalized.startUrl === value.startUrl &&
        JSON.stringify(normalized.origins) === JSON.stringify(value.origins) &&
        JSON.stringify(normalized.imageOrigins) === JSON.stringify(value.imageOrigins)
      );
    } catch {
      return false;
    }
  }),
);
export type BrowserPolicy = typeof BrowserPolicy.Type;
