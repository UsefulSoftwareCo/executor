import { parseUrl } from "./url.ts";
import { Schema } from "effect";
import { getDomain } from "tldts";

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
const wildcardPattern = /^https:\/\/\*\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;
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

// A host-only capability: no app declaration or serialized grant can request it.
export const publicSignIn = Symbol("local interactive sign-in");
export type OriginPolicy = readonly string[] | typeof publicSignIn;

export const allowsDestination = (policy: OriginPolicy, origin: string) => {
  if (policy !== publicSignIn) return allowsOrigin(policy, origin);
  const url = parseUrl(origin);
  if (!url || url.protocol !== "https:" || url.origin !== origin || url.port) return false;
  // Only canonical DNS names. The CONNECT proxy also resolves and validates
  // every address, then connects to the checked IP rather than resolving twice.
  return (
    /^[a-z0-9.-]+\.[a-z]{2,63}$/u.test(url.hostname) &&
    !/\.(localhost|local|internal|home|lan|arpa|onion)$/u.test(url.hostname)
  );
};

const Grant = Schema.Struct({
  app: Id,
  identity: Id,
  tokenHash: Hex,
  watchers: Schema.optionalKey(Schema.Boolean),
  sharedProfiles: Schema.optionalKey(Schema.Boolean),
  viewerUser: Schema.optionalKey(Id),
  url: Schema.optionalKey(Schema.String),
  origins: Schema.NonEmptyArray(Origin),
  expiresAt: Schema.Int,
});
export type Grant =
  | (typeof Grant.Type & { readonly declared?: never })
  | (Omit<typeof Grant.Type, "tokenHash"> & {
      readonly declared: true;
      readonly sharedProfiles: true;
    });
// Resource and identity-provider permissions must not let a tool open a third-party account.
export const toolOrigins = (grant: Grant) =>
  grant.declared && grant.url ? [new URL(grant.url).origin] : grant.origins;

export const Tenant = Schema.Struct({
  organization: Id,
  snapshotKey: Hex,
  grants: Schema.Array(Grant),
  automatic: Schema.optionalKey(Schema.Boolean),
  resources: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ app: Id, url: Schema.String, hosts: Schema.Array(Schema.String) }),
    ),
  ),
});
export type Tenant = typeof Tenant.Type;
export const decodeTenant = Schema.decodeUnknownSync(Schema.fromJsonString(Tenant));
export const validateTenant = (tenant: Tenant) => {
  const tokens = new Set<string>();
  const viewers = new Set<string>();
  const scopes = new Set<string>();
  for (const grant of tenant.grants) {
    if (
      grant.sharedProfiles &&
      (!grant.url ||
        grant.viewerUser ||
        tenant.grants.some((other) => other !== grant && other.app === grant.app))
    )
      throw new Error("Shared profiles need one site policy per app");
    if (grant.url !== undefined) {
      const viewer = grant.app + "." + (grant.viewerUser ?? "");
      if (viewers.has(viewer)) throw new Error("Ambiguous viewer");
      viewers.add(viewer);
      const url = parseUrl(grant.url);
      if (!url || url.username || url.password || !grant.origins.includes(url.origin))
        throw new Error("Invalid viewer URL");
    }
    const key = grant.app + "." + grant.identity;
    if (tokens.has(grant.tokenHash) || scopes.has(key)) throw new Error("Duplicate grant");
    tokens.add(grant.tokenHash);
    scopes.add(key);
  }
  return tenant;
};

const accountId = (value: string) => /^acc_[a-zA-Z0-9_-]{1,120}$/u.test(value);
export const profileGrant = (grant: Grant, account: string | undefined) => {
  if (!grant.sharedProfiles) return account === undefined ? grant : undefined;
  if (!account || !accountId(account)) return undefined;
  return { ...grant, identity: "profile:" + account };
};

export const declaredGrant = (tenant: Tenant, app: string, site: string): Grant => {
  if (
    !tenant.automatic ||
    tenant.grants.some((g) => g.app === app) ||
    !/^app_[a-zA-Z0-9_-]{1,124}$/u.test(app) ||
    !/^[ -~]{1,2048}$/u.test(site)
  )
    throw new Error("Site unavailable");
  const [url, ...extra] = site.split(" ");
  const watchers = extra[0] === "watchers";
  const origins =
    tenant.resources?.find((rule) => rule.app === app && rule.url === url)?.hosts ?? [];
  const start = url && parseUrl(url);
  if (
    !start ||
    start.protocol !== "https:" ||
    start.href !== url ||
    start.username ||
    start.password ||
    start.search ||
    start.hash ||
    extra.length !== (watchers ? 1 : 0) ||
    origins.length > 31 ||
    !Schema.is(Origin)(start.origin) ||
    !origins.every((value) => Schema.is(Origin)(value) || wildcardOrigin(value))
  )
    throw new Error("Invalid site");
  return {
    app,
    declared: true,
    sharedProfiles: true,
    identity: "shared",
    url,
    origins: [start.origin, ...origins],
    ...(watchers ? { watchers: true } : {}),
    expiresAt: Date.now() + 31 * 60_000,
  };
};

export const profileDescriptor = (organization: string, grant: Grant) =>
  JSON.stringify([
    organization,
    grant.app,
    grant.identity,
    [...grant.origins].sort(),
    ...(grant.watchers ? ["watchers"] : []),
    ...(grant.declared && grant.url ? [new URL(grant.url).origin] : []),
    ...(grant.viewerUser ? [grant.viewerUser] : []),
  ]);

export const Erasure = Schema.Union([
  Schema.Struct({ scope: Schema.Literal("organization") }),
  Schema.Struct({
    scope: Schema.Literal("account"),
    account: Schema.String.check(Schema.makeFilter(accountId)),
  }),
]);
export type Erasure = typeof Erasure.Type;
