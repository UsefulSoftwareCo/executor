import { once } from "node:events";
import { mkdtemp } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "playwright";
import type { declaredGrant } from "../../packages/browser/src/policy.ts";
import { browserEndpoint } from "../../packages/browser/src/server.ts";
import type { sessions } from "../../packages/browser/src/sessions.ts";

export const workspace = async (name: string) => {
  const executablePath = process.env.EXECUTOR_BROWSE_BIN;
  if (!executablePath) throw new Error("Set EXECUTOR_BROWSE_BIN to the signed Browse executable");
  return { executablePath, profileRoot: await mkdtemp(join(tmpdir(), `executor-${name}-`)) };
};

export const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener");
  return "http://127.0.0.1:" + address.port;
};

export const serve = (
  secret: string,
  tenant: Parameters<typeof declaredGrant>[0],
  pool: ReturnType<typeof sessions>,
) =>
  browserEndpoint(
    secret,
    () => ({ tenant, pool, hostOrganization: tenant.organization }),
    () => pool.close(),
  );

export const reaches = (page: Page, url: string) =>
  page.evaluate(
    (address) =>
      fetch(address, { mode: "no-cors" }).then(
        () => true,
        () => false,
      ),
    url,
  );
