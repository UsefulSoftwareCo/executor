import { expect } from "@effect/vitest";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { OrganizationId } from "@executor-js/hosted-server/organization";
import { hostedProduct, hostedTestHost, startWebSocketEcho, tests } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./outbound-websocket.verifies.ts";

const source = (origin: string) => `
import { defineApp, defineProvider, object, query, router, secrets, string } from "apps";

const service = defineProvider({
  name: "WebSocket Echo",
  hosts: [${JSON.stringify(new URL(origin).host)}],
  auth: { key: secrets({ label: "Key", fields: object({ token: string() }) }) },
});

const origin = ${JSON.stringify(origin)};
const exchange = async (socket, message, accept) => {
  try {
    return await new Promise((resolve, reject) => {
      socket.addEventListener("message", event => resolve(event.data), { once: true });
      socket.addEventListener("close", () => reject(new Error("Socket closed before reply")), { once: true });
      socket.addEventListener("error", () => reject(new Error("Socket failed")), { once: true });
      if (accept) {
        socket.accept();
        socket.send(message);
      } else {
        socket.addEventListener("open", () => socket.send(message), { once: true });
      }
    });
  } finally {
    socket.close(1000);
  }
};

const upgrade = async (message, headers) => {
  const response = await fetch(origin, { headers: { Upgrade: "websocket", ...headers } });
  if (response.status !== 101 || !response.webSocket)
    throw new Error("Expected a WebSocket upgrade, got " + response.status);
  const read = name => response.headers.get(name);
  return {
    status: response.status,
    upstream: read("x-upstream"),
    challenge: read("www-authenticate"),
    message: await exchange(response.webSocket, message, true),
  };
};

export default defineApp({ user: { accounts: { service } } }, {
  tools: router({
    echo: query({ input: object({ message: string() }) }, async (ctx, { message }) => ({
      plain: await upgrade(message, {}),
      constructorEcho: await exchange(new WebSocket(${JSON.stringify(origin.replace(/^http:/u, "ws:"))}), message, false),
      linked: await upgrade(message, { authorization: "Bearer " + ctx.user.accounts.service.fields.token }),
    })),
    http: query({ input: object({}) }, async () => {
      const ordinary = await fetch(origin);
      const empty = await fetch(origin + "/empty");
      const head = await fetch(origin, { method: "HEAD" });
      return {
        ordinary: [ordinary.status, ordinary.headers.get("x-upstream"), await ordinary.text()],
        empty: [empty.status, empty.headers.get("x-upstream"), await empty.text()],
        head: [head.status, head.headers.get("x-upstream"), await head.text()],
      };
    }),
  }),
});`;

tests(declarations, {
  "upgrades-and-http": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const api = yield* host.api(HostedApi);
      const organization = yield* Schema.decodeUnknownEffect(OrganizationId)(host.organization.id);
      const token = "echo-test-token";
      const origin = yield* startWebSocketEcho(token);
      const release = yield* api.framework.release({ params: { organization } });
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: {
          name: "WebSocket Echo",
          files: [
            { path: "index.ts", content: source(origin) },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "echo",
                type: "module",
                dependencies: { apps: release.version },
              }),
            },
          ],
        },
      });
      const params = { organization, app: app.id };
      const workspace = yield* api.appManagement.source({ params });
      yield* api.appManagement.deploy({ params, payload: { commit: workspace.revision.commit } });
      const pending = yield* api.appAccounts.userConnect({
        params: { ...params, requirement: "service" },
        payload: {},
      });
      const account = yield* api.accounts.submit({
        params: { organization, connection: pending.id },
        payload: { method: "key", label: "Echo key", fields: Redacted.make({ token }) },
      });
      yield* api.appAccounts.userLink({
        params: { ...params, requirement: "service", account: account.id },
      });
      const client = yield* host.http();
      const call = (tool: string, input: Record<string, string>) =>
        Effect.gen(function* () {
          const response = yield* client.execute(
            HttpClientRequest.post(
              `/api/organizations/${organization}/apps/${app.id}/tools/call`,
            ).pipe(HttpClientRequest.bodyJsonUnsafe({ tool, input })),
          );
          return { status: response.status, body: yield* response.json };
        });
      expect(yield* call("http", {})).toEqual({
        status: 200,
        body: {
          ordinary: [202, "echo", "ordinary response"],
          empty: [204, "empty", ""],
          head: [202, "echo", ""],
        },
      });
      const message = "hello through the outbound gateway";
      expect(yield* call("echo", { message })).toEqual({
        status: 200,
        body: {
          plain: { status: 101, upstream: "echo", challenge: 'Bearer realm="echo"', message },
          constructorEcho: message,
          linked: {
            status: 101,
            upstream: "echo",
            challenge: null,
            message: `authenticated:${message}`,
          },
        },
      });
    }),
});
