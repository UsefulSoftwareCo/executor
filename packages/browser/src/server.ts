import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Schema } from "effect";
import { digest } from "./state.ts";
import {
  declaredGrant,
  profileGrant,
  Erasure,
  relaySecretHeader,
  viewerActions,
  type Tenant,
} from "./policy.ts";
import { ProfileBusy, ViewerEnded, type sessions } from "./sessions.ts";

const Rpc = Schema.Struct({
  jsonrpc: Schema.Literal("2.0"),
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
const Params = Schema.Struct({
  name: Schema.String,
  arguments: Schema.Record(Schema.String, Schema.Unknown),
});
const read = async (request: IncomingMessage, limit = 128 * 1024) => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error("Body exceeds limit");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
};
const equal = (a: string, b: string) =>
  timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));

interface Selected {
  tenant: Tenant;
  pool: ReturnType<typeof sessions>;
  hostOrganization: string;
}

export const browserEndpoint = (
  secret: string,
  select: (
    organization: string | undefined,
  ) => Selected | undefined | Promise<Selected | undefined>,
  close: () => Promise<void>,
) => {
  if (secret.length < 32) throw new Error("Missing relay secret");
  let drain: Promise<void> | undefined;
  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const end = (status: number) => response.writeHead(status).end();
    response.setHeader("cache-control", "no-store");
    if (request.url === "/ready" && request.method === "GET") return end(drain ? 503 : 204);
    if (request.method !== "POST" || request.headers.origin !== undefined) return end(404);
    const authorized = /^Bearer [a-zA-Z0-9_-]{43,128}$/u.test(request.headers.authorization ?? "");
    const relay = request.headers[relaySecretHeader];
    if (typeof relay !== "string" || !equal(relay, secret)) return end(401);
    if (request.url === "/drain") {
      drain ??= close();
      return drain.then(
        () => end(204),
        () => end(503),
      );
    }
    if (drain) return end(503);
    const organization = request.headers["x-executor-organization"];
    if (Array.isArray(organization)) return end(403);
    const selected = await select(organization);
    if (drain) return end(503);
    if (!selected) return end(403);
    const { tenant, pool, hostOrganization } = selected;
    if (request.url === "/erase") {
      if (organization !== hostOrganization) return end(403);
      const removal = Schema.decodeUnknownSync(Schema.fromJsonString(Erasure))(await read(request));
      if (removal.scope === "organization") await pool.erase();
      else await pool.erase(removal.account);
      return end(204);
    }
    const profile = request.headers["x-executor-browser-profile"];
    if (Array.isArray(profile)) return end(403);
    const site = request.headers["x-executor-browser-site"];
    const app = request.headers["x-executor-app-id"];
    if (typeof site !== "string" || typeof app !== "string" || organization !== hostOrganization)
      return end(403);
    const grant = profileGrant(declaredGrant(tenant, app, site), profile);
    if (request.url === "/viewer") {
      const owner = request.headers["x-executor-viewer-owner"];
      const action = request.headers["x-executor-viewer-action"];
      if (
        typeof owner !== "string" ||
        !/^[a-f0-9]{64}$/u.test(owner) ||
        typeof action !== "string" ||
        !viewerActions.includes(action)
      )
        return end(403);
      if (!grant) return end(404);
      const args = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
      )(await read(request));
      try {
        const value = await pool.view(grant, owner, action, args, response);
        if (action === "stream") return;
        return response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify(value));
      } catch (error) {
        if (error instanceof ProfileBusy) return end(409);
        if (error instanceof ViewerEnded) return end(410);
        return end(422);
      }
    }
    if (request.url !== "/mcp" || !authorized) return end(401);
    if (!grant) return end(403);
    const rpc = Schema.decodeUnknownSync(Schema.fromJsonString(Rpc))(
      await read(request, 1024 * 1024),
    );
    if (rpc.id === undefined) return end(202);
    const reply = (data: object) => {
      const payload = JSON.stringify({ jsonrpc: "2.0", id: rpc.id, ...data });
      if (Buffer.byteLength(payload) > 8 * 1024 * 1024) return end(413);
      return response.writeHead(200, { "content-type": "application/json" }).end(payload);
    };
    if (rpc.method === "initialize")
      return reply({
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "executor-browser", version: "1.0.0" },
        },
      });
    if (rpc.method !== "tools/call" || !Schema.is(Params)(rpc.params))
      return reply({ error: { code: -32601, message: "Unsupported method" } });
    try {
      const caller = new AbortController();
      response.once("close", () => {
        if (!response.writableFinished) caller.abort();
      });
      const { name, arguments: args } = rpc.params;
      const result =
        name === "browser_request"
          ? await pool.request(grant, args, caller.signal)
          : name === "browser_storage"
            ? await pool.storage(grant, args)
            : await pool.invoke(grant, name, args, caller.signal);
      return reply({ result: { content: [], structuredContent: result } });
    } catch (error) {
      const busy = error instanceof ProfileBusy;
      return reply({
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: busy
                ? "Browser profile is in use."
                : "Browser operation failed or was refused.",
            },
          ],
          ...(busy ? { structuredContent: { busy } } : {}),
        },
      });
    }
  };
  const server = createServer(
    { headersTimeout: 5000, requestTimeout: 15000 },
    (request, response) => {
      void handle(request, response).catch(() => {
        if (response.headersSent) response.destroy();
        else response.writeHead(400).end();
      });
    },
  );
  server.maxConnections = 128;
  return server;
};
