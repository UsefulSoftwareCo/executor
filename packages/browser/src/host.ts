import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { browserEndpoint } from "./server.ts";
import { decodeTenant, validateTenant, type Tenant } from "./policy.ts";
import { createRuntime } from "./runtime.ts";
import { sessions } from "./sessions.ts";
import { digest, snapshots } from "./state.ts";

interface Options {
  watcherTarget?: import("./watcher-delivery.ts").WatcherTarget;
  executablePath: string;
  stateDirectory: string;
  partitionProxies: boolean;
  secret?: string;
  listen?: { host: string; port: number };
  turn?: import("./turn.ts").TurnEndpoint;
  remote?: { url: string; secret: string };
  scope: { mode: "self-host"; snapshotKey: string } | { mode: "local" | "cloud"; tenant: Tenant };
}

export const browserTenant = (snapshotKey: string, configured?: string, automatic = false) => {
  try {
    if (configured === undefined)
      return decodeTenant(
        JSON.stringify({ organization: "local", grants: [], automatic: true, snapshotKey }),
      );
    const tenant = validateTenant(decodeTenant(configured));
    return automatic ? { ...tenant, automatic: true } : tenant;
  } catch {
    throw new Error("Invalid browser tenant or snapshot key");
  }
};

export const startBrowserHost = async (options: Options) => {
  const secret = options.secret ?? randomBytes(32).toString("hex");
  const { scope } = options;
  if (scope.mode === "self-host" && !/^[a-f0-9]{64}$/u.test(scope.snapshotKey))
    throw new Error("Expected a 256-bit snapshot key");
  const create = (tenant: Tenant) => {
    const settings = {
      organization: tenant.organization,
      executablePath: resolve(options.executablePath),
      profileRoot: tmpdir(),
      maxContexts: 8,
      localPeer: scope.mode === "local",
      publicViewer: scope.mode === "local" && !options.listen && !options.partitionProxies,
      nativeWindow: scope.mode === "local" && !options.listen && process.platform === "darwin",
      ...(options.turn ? { turn: options.turn } : {}),
      partitionProxies: options.partitionProxies,
      tabMs: 120000,
      ...(options.watcherTarget ? { watcherTarget: options.watcherTarget } : {}),
    };
    const root =
      scope.mode === "self-host"
        ? resolve(options.stateDirectory, digest(tenant.organization))
        : options.stateDirectory;
    const pool = sessions(
      createRuntime(settings),
      snapshots(root, tenant.snapshotKey, options.remote),
      settings,
    );
    return {
      tenant,
      pool,
      hostOrganization: scope.mode === "local" ? "local" : tenant.organization,
      last: Date.now(),
    };
  };
  const fixed = scope.mode === "self-host" ? undefined : create(scope.tenant);
  const hosts = new Map<string, ReturnType<typeof create>>();
  const select = (organization: string | undefined) => {
    if (scope.mode !== "self-host") return fixed;
    if (!organization || !/^[a-zA-Z0-9_-]{1,128}$/u.test(organization)) return undefined;
    let host = hosts.get(organization);
    if (!host) {
      if (hosts.size >= 32) return undefined;
      const snapshotKey = createHmac("sha256", scope.snapshotKey)
        .update("browser:" + organization)
        .digest("hex");
      host = create({ organization, automatic: true, grants: [], snapshotKey });
      hosts.set(organization, host);
    }
    host.last = Date.now();
    return host;
  };
  const cleanup = setInterval(() => {
    for (const [key, host] of hosts) {
      if (Date.now() - host.last < 900000) continue;
      hosts.delete(key);
      void host.pool.close().catch(() => console.error("Browser shutdown failed"));
    }
  }, 60000);
  cleanup.unref();
  const drain = async () => {
    clearInterval(cleanup);
    if (fixed) await fixed.pool.close();
    await Promise.all([...hosts.values()].map((host) => host.pool.close()));
  };
  const server = browserEndpoint(secret, select, drain);
  try {
    server.listen(options.listen ?? { port: 0, host: "127.0.0.1" });
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Browser listener unavailable");
    return {
      settings: { url: "http://127.0.0.1:" + address.port + "/mcp", secret },
      async close() {
        const closed = once(server, "close");
        server.close();
        server.closeAllConnections();
        await closed;
        await drain();
      },
    };
  } catch (error) {
    server.close();
    await drain();
    throw error;
  }
};
