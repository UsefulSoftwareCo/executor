import { Schema } from "effect";

const Id = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/u));
const Hex = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u));
const Origin = Schema.String.check(
  Schema.makeFilter((value) => {
    const url = URL.parse(value);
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
const imagePattern = /^https:\/\/\*\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,63}$/u;
const validImageOrigin = (value: string) =>
  value.length <= 261 && imagePattern.test(value) && !value.endsWith(".localhost");

export const allowsImage = (patterns: readonly string[] | undefined, url: URL) => {
  const dot = url.hostname.indexOf(".");
  return (
    url.protocol === "https:" &&
    !url.port &&
    !url.username &&
    !url.password &&
    dot > 0 &&
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(url.hostname.slice(0, dot)) &&
    !!patterns?.includes("https://*" + url.hostname.slice(dot))
  );
};

const Grant = Schema.Struct({
  app: Id,
  identity: Id,
  tokenHash: Hex,
  watchers: Schema.optionalKey(Schema.Boolean),
  realtime: Schema.optionalKey(Schema.Boolean),
  sharedProfiles: Schema.optionalKey(Schema.Boolean),
  initialAccount: Schema.optionalKey(Id),
  viewerUser: Schema.optionalKey(Id),
  startUrl: Schema.optionalKey(Schema.String),
  imageOrigins: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.makeFilter(validImageOrigin))),
  ),
  origins: Schema.NonEmptyArray(Origin),
  expiresAt: Schema.Int,
});
export type Grant =
  | (typeof Grant.Type & { readonly declared?: never })
  | (Omit<typeof Grant.Type, "tokenHash"> & {
      readonly declared: true;
      readonly sharedProfiles: true;
    });
export const Tenant = Schema.Struct({
  organization: Id,
  snapshotKey: Hex,
  grants: Schema.Array(Grant),
  automatic: Schema.optionalKey(Schema.Boolean),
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
      (!grant.startUrl ||
        grant.viewerUser ||
        tenant.grants.some((other) => other !== grant && other.app === grant.app))
    )
      throw new Error("Shared profiles need one site policy per app");
    if (grant.initialAccount && (!grant.sharedProfiles || !accountId(grant.initialAccount)))
      throw new Error("Invalid initial profile");
    if (grant.startUrl !== undefined) {
      const viewer = grant.app + "." + (grant.viewerUser ?? "");
      if (viewers.has(viewer)) throw new Error("Ambiguous viewer");
      viewers.add(viewer);
      const url = URL.parse(grant.startUrl);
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
  return account === grant.initialAccount ? grant : { ...grant, identity: "profile:" + account };
};

export const declaredGrant = (tenant: Tenant, app: string, site: string): Grant => {
  if (
    !tenant.automatic ||
    tenant.grants.some((g) => g.app === app) ||
    !/^app_[a-zA-Z0-9_-]{1,124}$/u.test(app) ||
    !/^[ -~]{1,2048}$/u.test(site)
  )
    throw new Error("Site unavailable");
  const [prefix, startUrl, mode, ...extra] = site.split(" ");
  const watchers = extra.includes("watchers");
  const origins = extra
    .filter((item) => item !== "watchers")
    .filter((item) => !item.startsWith("image:"));
  const imageOrigins = extra
    .filter((item) => item.startsWith("image:"))
    .map((item) => item.slice(6));
  const start = startUrl && URL.parse(startUrl);
  if (
    prefix !== "Browse" ||
    !start ||
    start.protocol !== "https:" ||
    start.href !== startUrl ||
    start.username ||
    start.password ||
    start.search ||
    start.hash ||
    (mode !== "standard" && mode !== "realtime") ||
    extra.length >= (watchers ? 33 : 32) ||
    !imageOrigins.every(validImageOrigin) ||
    ![start.origin, ...origins].every(Schema.is(Origin))
  )
    throw new Error("Invalid site");
  return {
    app,
    declared: true,
    sharedProfiles: true,
    identity: "shared",
    startUrl,
    origins: [start.origin, ...origins],
    ...(imageOrigins.length ? { imageOrigins } : {}),
    ...(watchers ? { watchers: true } : {}),
    realtime: mode === "realtime",
    expiresAt: Date.now() + 31 * 60_000,
  };
};
