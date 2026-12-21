import { eraseSnapshots, snapshotRequest, type SnapshotBucket } from "./snapshots.ts";
import { turn } from "./turn.ts";
import { WorkerEntrypoint } from "cloudflare:workers";
import { Schema } from "effect";
import {
  Erasure,
  legacyProfiles,
  Tenant,
  validateTenant,
  profileGrant,
  declaredGrant,
  allowsImage,
  allowsOrigin,
  type Grant,
} from "@executor-js/browser/policy";

interface Target {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}
interface Environment {
  EXECUTOR_BROWSER_SECRET: string;
  BROWSER_TENANTS?: string;
  BROWSER_SNAPSHOT_KEY: string;
  BROWSER_ORIGIN: string;
  EXECUTOR_WATCHER_ORIGIN?: string;
  BROWSER_TURN_HOST?: string;
  BROWSER_TURN_SECRET?: string;
  BROWSER_PARTITION_PROXIES?: string;
  BROWSERS: { getByName(name: string): Target };
  SNAPSHOTS: SnapshotBucket;
}
interface State {
  exports: { BrowserEgress(options: { props: { organization: string } }): Target };
  container: {
    running: boolean;
    images: { browse: string };
    start(options: {
      image: string;
      instance: string;
      enableInternet: boolean;
      env: Record<string, string>;
    }): void;
    interceptOutboundHttps(host: string, handler: Target): Promise<void>;
    getTcpPort(port: number): Target;
    setInactivityTimeout(ms: number): Promise<void>;
    destroy(): Promise<void>;
  };
  storage: { get(key: string): Promise<unknown>; put(key: string, value: string): Promise<void> };
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
}

const bytes = (text: string) => new TextEncoder().encode(text);
const hex = (value: ArrayBuffer) =>
  Array.from(new Uint8Array(value), (n) => n.toString(16).padStart(2, "0")).join("");
const hash = async (value: string) => hex(await crypto.subtle.digest("SHA-256", bytes(value)));
const derive = async (secret: string, scope: string) => {
  const key = await crypto.subtle.importKey(
    "raw",
    bytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(await crypto.subtle.sign("HMAC", key, bytes(scope)));
};
const equal = async (a: string, b: string) => {
  const x = await hash(a),
    y = await hash(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
};
const tenants = (env: Environment) => {
  if (!env.BROWSER_TENANTS) return [];
  const values = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NonEmptyArray(Tenant)))(
    env.BROWSER_TENANTS,
  ).map(validateTenant);
  const apps = new Map<string, string>();
  const owners = new Set<string>();
  for (const tenant of values) {
    if (owners.has(tenant.organization)) throw new Error("Duplicate organization");
    owners.add(tenant.organization);
    for (const { app } of tenant.grants) {
      if (apps.has(app) && apps.get(app) !== tenant.organization) throw new Error("Ambiguous app");
      apps.set(app, tenant.organization);
    }
  }
  return values;
};
const organizationTenant = async (env: Environment, org: string) => {
  if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(org)) return undefined;
  if (!env.BROWSER_SNAPSHOT_KEY || !/^[a-f0-9]{64}$/u.test(env.BROWSER_SNAPSHOT_KEY))
    return undefined;
  const existing = tenants(env).find((t) => t.organization === org);
  if (existing) return existing;
  return {
    organization: org,
    snapshotKey: await derive(env.BROWSER_SNAPSHOT_KEY, "browser:" + org),
    grants: [],
    automatic: true,
  } satisfies Tenant;
};
const refused = (status = 403) => new Response(null, { status });
const route = async (request: Request, env: Environment, storageOwner?: string) => {
  const url = new URL(request.url);
  if (
    url.origin !== env.BROWSER_ORIGIN ||
    url.protocol !== "https:" ||
    url.search ||
    env.EXECUTOR_BROWSER_SECRET.length < 32
  )
    return refused();
  const token = request.headers
    .get("authorization")
    ?.match(/^Bearer ([A-Za-z0-9_-]{43,128})$/u)?.[1];
  if (url.pathname === "/erase" && storageOwner === undefined) {
    const org = request.headers.get("x-executor-organization");
    if (
      !org ||
      !/^[a-zA-Z0-9_-]{1,128}$/u.test(org) ||
      request.method !== "POST" ||
      !(await equal(
        request.headers.get("x-executor-browser-secret") ?? "",
        env.EXECUTOR_BROWSER_SECRET,
      ))
    )
      return refused();
    return env.BROWSERS.getByName(org).fetch(
      new Request("https://internal/erase", {
        method: "POST",
        headers: { "x-executor-organization": org },
        body: request.body,
      }),
    );
  }
  if (!token && url.pathname !== "/viewer") return refused();
  const match = /^\/state\/([a-zA-Z0-9_-]{1,128})\/([a-f0-9]{64})(?:\.([a-f0-9]{64}))?$/u.exec(
    url.pathname,
  );
  if (match) {
    const org = match[1];
    if (
      !token ||
      !org ||
      storageOwner !== org ||
      !(await equal(token, await derive(env.BROWSER_SNAPSHOT_KEY, "store:" + org)))
    )
      return refused();
    if (!match[2]) return refused();
    return snapshotRequest(env.SNAPSHOTS, request, org, match[2], match[3]);
  }
  if (
    (url.pathname !== "/mcp" && url.pathname !== "/viewer") ||
    request.method !== "POST" ||
    !(await equal(
      request.headers.get("x-executor-browser-secret") ?? "",
      env.EXECUTOR_BROWSER_SECRET,
    ))
  )
    return refused();
  const app = request.headers.get("x-executor-app-id");
  const profile = request.headers.get("x-executor-browser-profile") ?? undefined;
  if (!app) return refused();
  const site = request.headers.get("x-executor-browser-site");
  const org = request.headers.get("x-executor-organization");
  const headers = new Headers({
    "content-type": "application/json",
    "x-executor-app-id": app,
  });
  if (profile) headers.set("x-executor-browser-profile", profile);
  let grant: Grant | undefined;
  if (site !== null) {
    if (!org) return refused();
    const tenant = await organizationTenant(env, org);
    if (!tenant) return refused();
    try {
      grant = declaredGrant(tenant, app, site);
    } catch {
      return refused();
    }
    if (allowsOrigin(grant.origins, env.BROWSER_ORIGIN)) return refused();
    headers.set("x-executor-browser-site", site);
  }
  if (url.pathname === "/viewer") {
    const user = request.headers.get("x-executor-viewer-user");
    const action = request.headers.get("x-executor-viewer-action");
    const owner = request.headers.get("x-executor-viewer-owner");
    if (
      !org ||
      !user ||
      !owner ||
      !/^[a-f0-9]{64}$/u.test(owner) ||
      !action ||
      !["open", "frame", "input", "stream", "signal", "close"].includes(action)
    )
      return refused();
    grant ??= tenants(env)
      .find((t) => t.organization === org)
      ?.grants.find(
        (g) => g.app === app && (g.sharedProfiles || g.viewerUser === user) && g.startUrl,
      );
    if (!grant) return refused(404);
    if (grant.expiresAt <= Date.now()) return refused(410);
    if (!profileGrant(grant, profile)) return refused(grant.declared ? 403 : 404);
    headers.set("x-executor-viewer-user", user);
    headers.set("x-executor-viewer-action", action);
    headers.set("x-executor-viewer-owner", owner);
    headers.set("x-executor-organization", org);
    return env.BROWSERS.getByName(org).fetch(new Request(request, { headers }));
  }
  if (!token) return refused();
  let organization = org;
  if (grant) {
    if (!profileGrant(grant, profile)) return refused();
  } else {
    const tokenHash = await hash(token);
    organization =
      tenants(env).find((t) =>
        t.grants.some(
          (g) =>
            g.app === app &&
            (g.sharedProfiles || g.tokenHash === tokenHash) &&
            profileGrant(g, profile) &&
            g.expiresAt > Date.now(),
        ),
      )?.organization ?? null;
  }
  if (!organization) return refused();
  headers.set("authorization", "Bearer " + token);
  headers.set("x-executor-organization", organization);
  return env.BROWSERS.getByName(organization).fetch(new Request(request, { headers }));
};

export default {
  async fetch(request: Request, env: Environment) {
    try {
      return await route(request, env);
    } catch {
      return refused(503);
    }
  },
};

export class BrowserEgress extends WorkerEntrypoint<Environment> {
  async fetch(request: Request) {
    const props = Schema.decodeUnknownSync(Schema.Struct({ organization: Schema.String }))(
      this.ctx.props,
    );
    const org = props.organization;
    const tenant = await organizationTenant(this.env, org);
    if (!tenant) return refused();
    const url = new URL(request.url);
    if (url.origin === this.env.BROWSER_ORIGIN) {
      if (
        /^\/api\/webhooks\/app_[a-zA-Z0-9_-]{1,124}\/whk_[a-zA-Z0-9_-]{1,128}$/u.test(url.pathname)
      ) {
        const signature = request.headers.get("x-executor-watcher");
        if (
          !this.env.EXECUTOR_WATCHER_ORIGIN ||
          request.method !== "POST" ||
          !signature ||
          !/^[a-f0-9]{64}$/u.test(signature) ||
          !(await equal(
            request.headers.get("authorization") ?? "",
            "Bearer " + (await derive(this.env.BROWSER_SNAPSHOT_KEY, "store:" + org)),
          ))
        )
          return refused();
        const nonce = await request.text();
        if (!/^[a-f0-9-]{36}$/u.test(nonce)) return refused();
        const result = await fetch(this.env.EXECUTOR_WATCHER_ORIGIN + url.pathname, {
          method: "POST",
          redirect: "manual",
          headers: { "content-type": "text/plain", "x-executor-watcher": signature },
          body: nonce,
        });
        await result.body?.cancel();
        return new Response(null, { status: result.status });
      }
      if (url.pathname === "/image") {
        const target = URL.parse(request.headers.get("x-image-url") ?? "");
        if (
          !target ||
          request.method !== "GET" ||
          target.origin === url.origin ||
          !(await equal(
            request.headers.get("authorization") ?? "",
            "Bearer " + (await derive(this.env.BROWSER_SNAPSHOT_KEY, "store:" + org)),
          ))
        )
          return refused();
        if (
          !tenant.grants.some(
            (g) => g.expiresAt > Date.now() && allowsImage(g.imageOrigins, target),
          )
        ) {
          if (!tenant.automatic) return refused();
          const check = await this.env.BROWSERS.getByName(org).fetch("https://internal/egress", {
            headers: { origin: target.origin, image: "1" },
          });
          if (check.status !== 204) return refused();
        }
        return fetch(target.href, { redirect: "manual" });
      }
      if (
        url.pathname === "/turn" &&
        this.env.BROWSER_TURN_HOST &&
        this.env.BROWSER_TURN_SECRET &&
        (await equal(
          request.headers.get("authorization") ?? "",
          "Bearer " + (await derive(this.env.BROWSER_SNAPSHOT_KEY, "store:" + org)),
        ))
      )
        return turn(request, this.env.BROWSER_TURN_HOST, this.env.BROWSER_TURN_SECRET);
      if (!url.pathname.startsWith("/state/" + org + "/")) return refused();
      return route(request, this.env, org);
    }
    const upgrade = request.headers.get("upgrade");
    if (upgrade !== null && upgrade.toLowerCase() !== "websocket") return refused();
    if (
      !tenant.grants.some(
        (g) =>
          g.expiresAt > Date.now() &&
          allowsOrigin(g.origins, url.origin) &&
          (!upgrade || g.realtime),
      )
    ) {
      if (!tenant.automatic) return refused();
      const check = await this.env.BROWSERS.getByName(org).fetch("https://internal/egress", {
        headers: { origin: url.origin, realtime: upgrade ? "1" : "0" },
      });
      if (check.status !== 204) return refused();
    }
    return fetch(new Request(request, { redirect: "manual" }));
  }
}

export class OrganizationBrowser {
  private readonly sites = new Map<string, Grant>();
  private readonly state: State;
  private readonly env: Environment;
  constructor(state: State, env: Environment) {
    this.state = state;
    this.env = env;
  }
  async fetch(request: Request) {
    if (request.url === "https://internal/egress") {
      const origin = request.headers.get("origin");
      const image = request.headers.get("image") === "1" && origin ? URL.parse(origin) : undefined;
      const realtime = request.headers.get("realtime") === "1";
      return origin &&
        [...this.sites.values()].some(
          (g) =>
            g.expiresAt > Date.now() &&
            (image
              ? allowsImage(g.imageOrigins, image)
              : allowsOrigin(g.origins, origin) && (!realtime || g.realtime)),
        )
        ? refused(204)
        : refused();
    }
    const org = request.headers.get("x-executor-organization");
    if (!org) return refused();
    const tenant = await organizationTenant(this.env, org);
    if (!tenant) return refused();
    if (request.url === "https://internal/erase") {
      const removal = Schema.decodeUnknownSync(Erasure)(await request.json());
      const bucket = this.env.SNAPSHOTS;
      const { container, storage } = this.state;
      if (removal.scope === "organization") {
        await storage.put("erased", "1");
        this.sites.clear();
        await eraseSnapshots(bucket, org);
        if (container.running) await container.destroy();
      } else {
        const scope = await hash(removal.account);
        const legacy = await Promise.all(legacyProfiles(tenant, removal).map(hash));
        await eraseSnapshots(bucket, org, scope, legacy);
        if (container.running) {
          const response = await container.getTcpPort(8080).fetch("http://container/erase", {
            method: "POST",
            headers: {
              "x-executor-organization": org,
              "x-executor-browser-secret": await derive(
                this.env.BROWSER_SNAPSHOT_KEY,
                "relay:" + org,
              ),
            },
            body: JSON.stringify(removal),
          });
          if (response.status !== 204) return refused(503);
        }
      }
      return refused(204);
    }
    const site = request.headers.get("x-executor-browser-site");
    if (site) {
      const grant = declaredGrant(tenant, request.headers.get("x-executor-app-id") ?? "", site);
      for (const [key, value] of this.sites)
        if (value.expiresAt <= Date.now()) this.sites.delete(key);
      const siteKey = JSON.stringify([grant.app, site]);
      if (this.sites.size >= 256 && !this.sites.has(siteKey)) return refused(429);
      this.sites.set(siteKey, grant);
    }
    const { container, storage } = this.state;
    const secret = await derive(this.env.BROWSER_SNAPSHOT_KEY, "relay:" + org);
    const config = JSON.stringify(tenant);
    const revision = await hash(
      JSON.stringify([
        config,
        secret,
        this.env.EXECUTOR_BROWSER_SECRET,
        container.images.browse,
        this.env.BROWSER_ORIGIN,
        this.env.EXECUTOR_WATCHER_ORIGIN,
        this.env.BROWSER_PARTITION_PROXIES,
        this.env.BROWSER_TURN_HOST,
      ]),
    );
    const port = await this.state.blockConcurrencyWhile(async () => {
      if (await storage.get("erased")) return undefined;
      if (container.running && (await storage.get("revision")) !== revision) {
        const drained = await container.getTcpPort(8080).fetch("http://container/drain", {
          method: "POST",
          headers: { "x-executor-browser-secret": secret },
          signal: AbortSignal.timeout(20000),
        });
        if (drained.status !== 204) throw new Error("Browser container did not drain");
        await container.destroy();
      }
      if (!container.running) {
        await storage.put("revision", revision);
        const egress = this.state.exports.BrowserEgress({ props: { organization: org } });
        await container.interceptOutboundHttps("*", egress);
        container.start({
          image: container.images.browse,
          instance: "standard-2",
          enableInternet: false,
          env: {
            BROWSER_TENANT: config,
            NODE_EXTRA_CA_CERTS: "/etc/cloudflare/certs/cloudflare-containers-ca.crt",
            BROWSER_CLOUDFLARE_EGRESS: "1",
            ...(this.env.EXECUTOR_WATCHER_ORIGIN ? { BROWSER_WATCHER_CALLBACKS: "1" } : {}),
            ...(this.env.BROWSER_TURN_HOST
              ? { BROWSER_TURN_URL: this.env.BROWSER_ORIGIN + "/turn" }
              : {}),
            BROWSER_PARTITION_PROXIES: this.env.BROWSER_PARTITION_PROXIES === "1" ? "1" : "0",
            EXECUTOR_BROWSER_SECRET: secret,
            SNAPSHOT_URL: this.env.BROWSER_ORIGIN + "/state/" + org,
            SNAPSHOT_SECRET: await derive(this.env.BROWSER_SNAPSHOT_KEY, "store:" + org),
          },
        });
      }
      await container.setInactivityTimeout(900000);
      return container.getTcpPort(8080);
    });
    if (!port) return refused(410);
    const headers = new Headers(request.headers);
    headers.set("x-executor-browser-secret", secret);
    for (let n = 0; n < 60; n++) {
      const ready = await port
        .fetch("http://container/ready", { signal: AbortSignal.timeout(1000) })
        .catch(() => undefined);
      if (ready?.status === 204)
        return port.fetch(
          headers.has("x-executor-viewer-owner")
            ? "http://container/viewer"
            : "http://container/mcp",
          {
            method: "POST",
            headers,
            body: request.body,
            redirect: "manual",
          },
        );
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return refused(503);
  }
}
