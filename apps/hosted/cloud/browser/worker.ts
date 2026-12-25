import {
  eraseSnapshots,
  snapshotRequest,
  snapshotTarget,
  type SnapshotBucket,
} from "./snapshots.ts";
import { turn } from "./turn.ts";
import { WorkerEntrypoint } from "cloudflare:workers";
import { Schema } from "effect";
import {
  Erasure,
  Tenant,
  profileGrant,
  declaredGrant,
  relaySecretHeader,
  viewerActions,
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
  storage: {
    get(key: string): Promise<unknown>;
    put(key: string, value: unknown): Promise<void>;
    delete(key: string): Promise<unknown>;
    list(options: { prefix: string }): Promise<Map<string, unknown>>;
  };
  blockConcurrencyWhile<T>(callback: () => Promise<T>): Promise<T>;
}

const containerStartMs = 75_000;
const drainMs = 60_000;
const drainAttemptMs = 20_000;
const siteRenewalMs = 15 * 60_000;

const Site = Schema.Struct({ origins: Schema.Array(Schema.String), expiresAt: Schema.Number });
const decodeSite = Schema.decodeUnknownSync(Site);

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
const storeToken = (env: Environment, org: string) =>
  derive(env.BROWSER_SNAPSHOT_KEY, "store:" + org);
const logFailure = (event: string, error: unknown) =>
  console.error(event + ": " + (error instanceof Error ? error.name : "Error"));

const organizationId = /^[a-zA-Z0-9_-]{1,128}$/u;
const decodeTenants = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Tenant)));
let tenants: readonly Tenant[] | undefined;
const organizationTenant = async (env: Environment, org: string): Promise<Tenant | undefined> => {
  if (!organizationId.test(org)) return undefined;
  if (!env.BROWSER_SNAPSHOT_KEY || !/^[a-f0-9]{64}$/u.test(env.BROWSER_SNAPSHOT_KEY))
    return undefined;
  tenants ??= decodeTenants(env.BROWSER_TENANTS ?? "[]");
  return (
    tenants.find((t) => t.organization === org) ?? {
      organization: org,
      snapshotKey: await derive(env.BROWSER_SNAPSHOT_KEY, "browser:" + org),
    }
  );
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
      !organizationId.test(org) ||
      request.method !== "POST" ||
      !(await equal(request.headers.get(relaySecretHeader) ?? "", env.EXECUTOR_BROWSER_SECRET))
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
  const match = /^\/state\/([^/]+)\/([a-z0-9.]+)$/u.exec(url.pathname);
  if (match) {
    const org = match[1];
    if (!token || !org || storageOwner !== org || !(await equal(token, await storeToken(env, org))))
      return refused();
    const target = snapshotTarget(match[2] ?? "");
    return target ? snapshotRequest(env.SNAPSHOTS, request, org, target) : refused();
  }
  if (
    (url.pathname !== "/mcp" && url.pathname !== "/viewer") ||
    request.method !== "POST" ||
    !(await equal(request.headers.get(relaySecretHeader) ?? "", env.EXECUTOR_BROWSER_SECRET))
  )
    return refused();
  const app = request.headers.get("x-executor-app-id");
  const profile = request.headers.get("x-executor-browser-profile");
  const site = request.headers.get("x-executor-browser-site");
  const org = request.headers.get("x-executor-organization");
  const tenant = org && (await organizationTenant(env, org));
  if (!app || !profile || site === null || !tenant) return refused();
  let grant: Grant | undefined;
  try {
    grant = profileGrant(declaredGrant(tenant, app, site), profile);
  } catch {
    return refused();
  }
  if (!grant || allowsOrigin(grant.origins, env.BROWSER_ORIGIN)) return refused();
  const headers = new Headers({
    "content-type": "application/json",
    "x-executor-app-id": app,
    "x-executor-browser-profile": profile,
    "x-executor-browser-site": site,
    "x-executor-organization": org,
  });
  if (url.pathname === "/viewer") {
    const action = request.headers.get("x-executor-viewer-action");
    const owner = request.headers.get("x-executor-viewer-owner");
    if (!owner || !/^[a-f0-9]{64}$/u.test(owner) || !action || !viewerActions.includes(action))
      return refused();
    headers.set("x-executor-viewer-action", action);
    headers.set("x-executor-viewer-owner", owner);
    return env.BROWSERS.getByName(org).fetch(new Request(request, { headers }));
  }
  if (!token) return refused();
  headers.set("authorization", "Bearer " + token);
  return env.BROWSERS.getByName(org).fetch(new Request(request, { headers }));
};

export default {
  async fetch(request: Request, env: Environment) {
    try {
      return await route(request, env);
    } catch (error) {
      logFailure("Browser request failed", error);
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
            "Bearer " + (await storeToken(this.env, org)),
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
      if (
        url.pathname === "/turn" &&
        this.env.BROWSER_TURN_HOST &&
        this.env.BROWSER_TURN_SECRET &&
        (await equal(
          request.headers.get("authorization") ?? "",
          "Bearer " + (await storeToken(this.env, org)),
        ))
      )
        return turn(request, this.env.BROWSER_TURN_HOST, this.env.BROWSER_TURN_SECRET);
      if (!url.pathname.startsWith("/state/" + org + "/")) return refused();
      return route(request, this.env, org);
    }
    const upgrade = request.headers.get("upgrade");
    if (upgrade !== null && upgrade.toLowerCase() !== "websocket") return refused();
    const check = await this.env.BROWSERS.getByName(org).fetch("https://internal/egress", {
      headers: { origin: url.origin },
    });
    if (check.status !== 204) return refused();
    return fetch(new Request(request, { redirect: "manual" }));
  }
}

export class OrganizationBrowser {
  private readonly sites = new Map<string, typeof Site.Type>();
  private readonly state: State;
  private readonly env: Environment;
  private ready = false;
  private intercepted = false;
  private drainingSince: number | undefined;
  constructor(state: State, env: Environment) {
    this.state = state;
    this.env = env;
    void state.blockConcurrencyWhile(async () => {
      for (const [key, site] of await state.storage.list({ prefix: "site:" }))
        this.sites.set(key, decodeSite(site));
    });
  }
  private async forgetSites(matches: (site: typeof Site.Type) => boolean) {
    const keys = [...this.sites].filter(([, site]) => matches(site)).map(([key]) => key);
    for (const key of keys) this.sites.delete(key);
    await Promise.all(keys.map((key) => this.state.storage.delete(key)));
  }
  private async intercept(organization: string) {
    const egress = this.state.exports.BrowserEgress({ props: { organization } });
    await this.state.container.interceptOutboundHttps("*", egress);
    this.intercepted = true;
  }
  private async stopped(secret: string) {
    const { container } = this.state;
    this.drainingSince ??= Date.now();
    try {
      const { status } = await container.getTcpPort(8080).fetch("http://container/drain", {
        method: "POST",
        headers: { [relaySecretHeader]: secret },
        signal: AbortSignal.timeout(drainAttemptMs),
      });
      if (status !== 204) console.error("Browser container drain failed: " + status);
    } catch (error) {
      if (Date.now() - this.drainingSince < drainMs) return false;
      logFailure("Browser container drain abandoned", error);
    }
    await container.destroy();
    this.drainingSince = undefined;
    return true;
  }
  async fetch(request: Request) {
    if (request.url === "https://internal/egress") {
      const origin = request.headers.get("origin");
      return origin &&
        [...this.sites.values()].some(
          (g) => g.expiresAt > Date.now() && allowsOrigin(g.origins, origin),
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
        await this.forgetSites(() => true);
        await eraseSnapshots(bucket, org);
        if (container.running) await container.destroy();
      } else {
        const scope = await hash(removal.account);
        await eraseSnapshots(bucket, org, scope);
        if (container.running) {
          const response = await container.getTcpPort(8080).fetch("http://container/erase", {
            method: "POST",
            headers: {
              "x-executor-organization": org,
              [relaySecretHeader]: await derive(this.env.BROWSER_SNAPSHOT_KEY, "relay:" + org),
            },
            body: JSON.stringify(removal),
          });
          if (response.status !== 204) return refused(503);
        }
      }
      return refused(204);
    }
    const site = request.headers.get("x-executor-browser-site") ?? "";
    const grant = declaredGrant(tenant, request.headers.get("x-executor-app-id") ?? "", site);
    const { container, storage } = this.state;
    await this.forgetSites(({ expiresAt }) => expiresAt <= Date.now());
    const siteKey = "site:" + (await hash(JSON.stringify([grant.app, site])));
    const saved = this.sites.get(siteKey);
    if (this.sites.size >= 256 && !saved) return refused(429);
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
        this.env.BROWSER_TURN_HOST,
      ]),
    );
    const port = await this.state.blockConcurrencyWhile(async () => {
      if (await storage.get("erased")) return 410;
      // external: Cloudflare drops the handler when this object restarts, and a draining container still saves through it.
      if (container.running && !this.intercepted) await this.intercept(org);
      if (container.running && (await storage.get("revision")) !== revision)
        if (!(await this.stopped(secret))) return 503;
      if (!container.running) {
        this.ready = false;
        await storage.put("revision", revision);
        await this.intercept(org);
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
            EXECUTOR_BROWSER_SECRET: secret,
            SNAPSHOT_URL: this.env.BROWSER_ORIGIN + "/state/" + org,
            SNAPSHOT_SECRET: await storeToken(this.env, org),
          },
        });
      }
      await container.setInactivityTimeout(900000);
      return container.getTcpPort(8080);
    });
    if (typeof port === "number") return refused(port);
    if (
      !saved ||
      String(saved.origins) !== String(grant.origins) ||
      saved.expiresAt < Date.now() + siteRenewalMs
    ) {
      const { origins, expiresAt } = grant;
      this.sites.set(siteKey, { origins, expiresAt });
      await storage.put(siteKey, { origins, expiresAt });
    }
    const headers = new Headers(request.headers);
    headers.set(relaySecretHeader, secret);
    const deadline = Date.now() + containerStartMs;
    while (Date.now() < deadline) {
      this.ready ||= await port
        .fetch("http://container/ready", { signal: AbortSignal.timeout(1000) })
        .then(
          (response) => response.status === 204,
          () => false,
        );
      if (this.ready)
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
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return refused(503);
  }
}
