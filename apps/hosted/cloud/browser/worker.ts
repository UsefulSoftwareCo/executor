import { eraseSnapshots, snapshotRequest, type SnapshotBucket } from "./snapshots.ts";
import { turn } from "./turn.ts";
import { WorkerEntrypoint } from "cloudflare:workers";
import { Schema } from "effect";
import {
  Erasure,
  Tenant,
  profileGrant,
  declaredGrant,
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

const containerStartMs = 75_000;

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
const tenants = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Tenant)));
const organizationTenant = async (env: Environment, org: string): Promise<Tenant | undefined> => {
  if (!/^[a-zA-Z0-9_-]{1,128}$/u.test(org)) return undefined;
  if (!env.BROWSER_SNAPSHOT_KEY || !/^[a-f0-9]{64}$/u.test(env.BROWSER_SNAPSHOT_KEY))
    return undefined;
  return (
    tenants(env.BROWSER_TENANTS ?? "[]").find((t) => t.organization === org) ?? {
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
  const match =
    /^\/state\/([a-zA-Z0-9_-]{1,128})\/([a-f0-9]{64})(?:\.([a-f0-9]{64}))?(\.cache)?$/u.exec(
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
    return snapshotRequest(env.SNAPSHOTS, request, org, match[2], match[3], !!match[4]);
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
    if (
      !owner ||
      !/^[a-f0-9]{64}$/u.test(owner) ||
      !action ||
      !["open", "frame", "input", "stream", "signal", "close"].includes(action)
    )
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
    const check = await this.env.BROWSERS.getByName(org).fetch("https://internal/egress", {
      headers: { origin: url.origin },
    });
    if (check.status !== 204) return refused();
    return fetch(new Request(request, { redirect: "manual" }));
  }
}

export class OrganizationBrowser {
  private readonly sites = new Map<string, Grant>();
  private readonly state: State;
  private readonly env: Environment;
  private ready = false;
  constructor(state: State, env: Environment) {
    this.state = state;
    this.env = env;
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
        this.sites.clear();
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
    const site = request.headers.get("x-executor-browser-site") ?? "";
    const grant = declaredGrant(tenant, request.headers.get("x-executor-app-id") ?? "", site);
    for (const [key, value] of this.sites)
      if (value.expiresAt <= Date.now()) this.sites.delete(key);
    const siteKey = JSON.stringify([grant.app, site]);
    if (this.sites.size >= 256 && !this.sites.has(siteKey)) return refused(429);
    this.sites.set(siteKey, grant);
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
        this.ready = false;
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
