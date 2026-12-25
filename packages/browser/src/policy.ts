import { parseUrl } from "./url.ts";
import { Schema } from "effect";
import { getDomain } from "tldts";

export const viewerActions = ["open", "input", "stream", "signal", "close"];
export const relaySecretHeader = "x-executor-browser-secret";

const Id = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/u));
const Hex = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const Origin = Schema.String.check(
  Schema.makeFilter((value) => {
    const url = parseUrl(value);
    return (
      !!url &&
      url.protocol === "https:" &&
      url.origin === value &&
      !url.port &&
      /^[a-z0-9.-]+$/u.test(url.hostname) &&
      !url.hostname.endsWith(".") &&
      !/^[0-9.]+$/u.test(url.hostname) &&
      url.hostname.includes(".") &&
      !url.hostname.endsWith(".localhost")
    );
  }),
);
const wildcardPattern =
  /^https:\/\/\*\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/u;
const validWildcard = (value: string) =>
  value.length <= 261 && wildcardPattern.test(value) && !value.endsWith(".localhost");

const matchesWildcard = (patterns: readonly string[], url: URL) => {
  const dot = url.hostname.indexOf(".");
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    dot > 0 &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(url.hostname.slice(0, dot)) &&
    patterns.includes("https://*" + url.hostname.slice(dot))
  );
};

const domain = (host: string) => getDomain(host, { allowPrivateDomains: true });
export const wildcardOrigin = (value: string) =>
  validWildcard(value) && !!domain(value.slice("https://*.".length));

export const sameSite = (a: string, b: string) => {
  const [first, second] = [parseUrl(a), parseUrl(b)];
  return !!first && !!second && domain(first.hostname) === domain(second.hostname);
};

export const allowsOrigin = (origins: readonly string[], origin: string) => {
  const url = parseUrl(origin);
  return (
    !!url &&
    url.origin === origin &&
    url.protocol === "https:" &&
    !url.port &&
    !url.hostname.includes("*") &&
    (origins.includes(origin) || matchesWildcard(origins, url))
  );
};

export const publicSignIn = Symbol("local interactive sign-in");
export type OriginPolicy = readonly string[] | typeof publicSignIn;

export const allowsDestination = (policy: OriginPolicy, origin: string) => {
  if (policy !== publicSignIn) return allowsOrigin(policy, origin);
  const url = parseUrl(origin);
  if (!url || url.protocol !== "https:" || url.origin !== origin || url.port) return false;
  // external: DNS answers can change between lookups, so the CONNECT proxy pins the address it validated.
  return (
    /^[a-z0-9.-]+\.[a-z]{2,63}$/u.test(url.hostname) &&
    !/\.(localhost|local|internal|home|lan|arpa|onion)$/u.test(url.hostname)
  );
};

export const allowed = (value: string, origins: OriginPolicy) => {
  const url = parseUrl(value);
  return !!url && !url.username && !url.password && allowsDestination(origins, url.origin);
};

export interface SiteGrant {
  readonly app: string;
  readonly url: string;
  readonly origins: readonly string[];
  readonly hosts?: readonly string[];
  readonly watchers?: boolean;
  readonly expiresAt: number;
}
export interface Grant extends SiteGrant {
  readonly account: string;
}
export const toolOrigins = (grant: SiteGrant) => [new URL(grant.url).origin];

export const Tenant = Schema.Struct({
  organization: Id,
  snapshotKey: Hex,
  resources: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ app: Id, url: Schema.String, hosts: Schema.Array(Schema.String) }),
    ),
  ),
});
export type Tenant = typeof Tenant.Type;
export const decodeTenant = Schema.decodeUnknownSync(Schema.fromJsonString(Tenant));

const accountId = (value: string) => /^acc_[a-zA-Z0-9_-]{1,120}$/u.test(value);
export const profileGrant = (grant: SiteGrant, account: string | undefined): Grant | undefined =>
  account && accountId(account) ? { ...grant, account } : undefined;

export const declaredGrant = (tenant: Tenant, app: string, site: string): SiteGrant => {
  if (!/^app_[a-zA-Z0-9_-]{1,124}$/u.test(app) || !/^[ -~]{1,2048}$/u.test(site))
    throw new Error("Site unavailable");
  const [url, ...extra] = site.split(" ");
  const watchers = extra[0] === "watchers";
  const approved =
    tenant.resources?.find((rule) => rule.app === app && rule.url === url)?.hosts ?? [];
  const hosts = extra.slice(watchers ? 1 : 0).filter((host) => !approved.includes(host));
  const origins = [...approved, ...hosts];
  const start = url && parseUrl(url);
  if (
    !start ||
    start.protocol !== "https:" ||
    start.href !== url ||
    start.username ||
    start.password ||
    start.search ||
    start.hash ||
    origins.length > 63 ||
    !Schema.is(Origin)(start.origin) ||
    !origins.every((value) => Schema.is(Origin)(value) || wildcardOrigin(value))
  )
    throw new Error("Invalid site");
  return {
    app,
    url,
    origins: [start.origin, ...origins],
    ...(hosts.length ? { hosts } : {}),
    ...(watchers ? { watchers: true } : {}),
    expiresAt: Date.now() + 31 * 60_000,
  };
};

export const profileDescriptor = (organization: string, grant: Grant) =>
  JSON.stringify([
    organization,
    grant.app,
    "profile:" + grant.account,
    grant.origins.filter((origin) => !grant.hosts?.includes(origin)).sort(),
    ...(grant.watchers ? ["watchers"] : []),
    new URL(grant.url).origin,
  ]);

export const Erasure = Schema.Union([
  Schema.Struct({ scope: Schema.Literal("organization") }),
  Schema.Struct({
    scope: Schema.Literal("account"),
    account: Schema.String.check(Schema.makeFilter(accountId)),
  }),
]);
export type Erasure = typeof Erasure.Type;
