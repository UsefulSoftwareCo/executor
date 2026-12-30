import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

const listen = (server: http.Server) =>
  new Promise<string>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0 }, () => {
      const address = server.address();
      if (address === null || typeof address === "string") reject(new Error("no port"));
      else resolve(`http://127.0.0.1:${address.port}`);
    });
  });

const packedApps = (root: string) => {
  const scratch = mkdtempSync(join(tmpdir(), "executor-surface-npm-"));
  try {
    const packed = spawnSync(
      "npm",
      ["pack", join(root, "packages/apps/dist"), "--ignore-scripts", "--pack-destination", scratch],
      { encoding: "utf8", env: { ...process.env, npm_config_update_notifier: "false" } },
    );
    const file = readdirSync(scratch).find((name) => name.endsWith(".tgz"));
    if (packed.status !== 0 || file === undefined)
      throw new Error(
        `Packing packages/apps/dist failed (run bun run apps:build first): ${packed.stderr}`,
      );
    return readFileSync(join(scratch, file));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
};

export const startRegistryStandIns = async (root: string) => {
  const manifest = JSON.parse(readFileSync(join(root, "packages/apps/dist/package.json"), "utf8"));
  const tarball = packedApps(root);
  const tarballPath = `/apps/-/apps-${manifest.version}.tgz`;
  const npm = http.createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://stand-in.invalid").pathname;
    if (path === tarballPath) {
      response.writeHead(200, { "content-type": "application/octet-stream" }).end(tarball);
      return;
    }
    if (path !== "/apps") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end(
      JSON.stringify({
        name: "apps",
        "dist-tags": { latest: manifest.version, beta: manifest.version },
        versions: {
          [manifest.version]: { ...manifest, dist: { tarball: `${npmUrl}${tarballPath}` } },
        },
      }),
    );
  });
  const npmUrl = await listen(npm);
  const registry = http.createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://stand-in.invalid").pathname;
    if (path === "/api/registry/apps")
      response.writeHead(200, { "content-type": "application/json" }).end("[]");
    else response.writeHead(404).end();
  });
  const registryUrl = await listen(registry);
  return {
    environment: { EXECUTOR_REGISTRY_URL: registryUrl, EXECUTOR_NPM_REGISTRY: npmUrl },
    close: () => {
      npm.closeAllConnections();
      registry.closeAllConnections();
      npm.close();
      registry.close();
    },
  };
};
