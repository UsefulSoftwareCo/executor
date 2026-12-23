import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sendPublic } from "../../packages/browser/src/direct.ts";
import { declaredGrant, profileGrant } from "../../packages/browser/src/policy.ts";
import { createRuntime } from "../../packages/browser/src/runtime.ts";
import { sessions } from "../../packages/browser/src/sessions.ts";
import { digest, snapshots, type State } from "../../packages/browser/src/state.ts";

export const scope = { identity: "managed", target: "headless" };
export const url = "https://example.com/";
export const cookie = (name: string, value: string, domain: string, path = "/") => ({
  name,
  value,
  domain,
  path,
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: "Lax" as const,
});

export const site = async (
  answer: (request: IncomingMessage, response: ServerResponse) => void,
  executablePath = "/no/browser/may/start",
) => {
  const seen: { host: string; path: string; headers: IncomingMessage["headers"]; body: string }[] =
    [];
  const server = createServer((incoming, response) => {
    void incoming.toArray().then((chunks) => {
      seen.push({
        host: String(incoming.headers["x-original-host"]),
        path: incoming.url ?? "",
        headers: incoming.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      answer(incoming, response);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing server");
  const send: typeof sendPublic = (target, { method, headers, body }, signal) =>
    new Promise((resolve, reject) => {
      const outgoing = request(
        {
          host: "127.0.0.1",
          port: address.port,
          path: target.pathname + target.search,
          method,
          headers: { ...headers, "x-original-host": target.host },
          signal,
        },
        resolve,
      );
      outgoing.once("error", reject);
      outgoing.end(body);
    });
  const profileRoot = await mkdtemp(join(tmpdir(), "executor-direct-"));
  const tenant = {
    organization: "local",
    snapshotKey: randomBytes(32).toString("hex"),
    resources: [{ app: "app_site", url, hosts: ["https://api.example.com"] }],
  };
  const options = {
    organization: tenant.organization,
    executablePath,
    profileRoot,
    maxContexts: 1,
    tabMs: 30000,
    send,
  };
  const store = snapshots(join(profileRoot, "state"), tenant.snapshotKey);
  const pool = sessions(createRuntime(options), store, options);
  const grant = profileGrant(declaredGrant(tenant, "app_site", url), "acc_one");
  if (!grant) throw new Error("Missing grant");
  const key =
    digest("acc_one") +
    "." +
    digest(
      JSON.stringify([
        "local",
        "app_site",
        "profile:acc_one",
        ["https://api.example.com", "https://example.com"],
        "https://example.com",
      ]),
    );
  return {
    seen,
    store,
    pool,
    key,
    grant,
    signIn: (cookies: State["cookies"]) =>
      store.save(key, { cookies, origins: [], nativeFiles: [], browserMajor: 146 }),
    call: (input: object) =>
      pool.request(grant, {
        ...scope,
        request: { method: "GET", headers: {}, ...input },
      }),
    async close() {
      await pool.close();
      server.closeAllConnections();
      server.close();
      await rm(profileRoot, { recursive: true, force: true });
    },
  };
};
