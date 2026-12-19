import { watcherTarget } from "./watcher-delivery.ts";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { browserTenant, startBrowserHost } from "./host.ts";
const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error("Missing " + name);
  return value;
};
const selfHost = process.env.BROWSER_SELF_HOST === "1";
const cloud = !selfHost && process.env.BROWSER_CONTAINER === "1";
const remote =
  cloud && process.env.SNAPSHOT_URL
    ? { url: required("SNAPSHOT_URL"), secret: required("SNAPSHOT_SECRET") }
    : undefined;
const host = await startBrowserHost({
  executablePath: required("EXECUTOR_BROWSE_BIN"),
  stateDirectory: remote
    ? resolve(tmpdir(), "executor-browser-checkpoints")
    : resolve(required("BROWSER_STATE_DIR")),
  partitionProxies: process.env.BROWSER_PARTITION_PROXIES === "1",
  secret: required("EXECUTOR_BROWSER_SECRET"),
  listen: { port: Number(process.env.PORT ?? 8789), host: cloud ? "0.0.0.0" : "127.0.0.1" },
  ...(remote
    ? {
        remote,
        ...(process.env.BROWSER_WATCHER_CALLBACKS === "1"
          ? { watcherTarget: watcherTarget(new URL(remote.url).origin, "Bearer " + remote.secret) }
          : {}),
      }
    : process.env.EXECUTOR_WATCHER_ORIGIN
      ? { watcherTarget: watcherTarget(process.env.EXECUTOR_WATCHER_ORIGIN) }
      : {}),
  ...(remote && process.env.BROWSER_TURN_URL
    ? { turn: { url: process.env.BROWSER_TURN_URL, secret: remote.secret } }
    : {}),
  scope: selfHost
    ? { mode: "self-host", snapshotKey: required("BROWSER_SNAPSHOT_KEY") }
    : {
        mode: cloud ? "cloud" : "local",
        tenant: browserTenant(
          process.env.BROWSER_TENANT ? "" : required("BROWSER_SNAPSHOT_KEY"),
          process.env.BROWSER_TENANT,
          process.env.BROWSER_AUTO_PROFILES === "1",
        ),
      },
});
const shutdown = () => host.close();
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
