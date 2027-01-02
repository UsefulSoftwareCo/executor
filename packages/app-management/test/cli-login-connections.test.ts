import { expect } from "@effect/vitest";
import { answersInTurn, checkoutCli, fixedAnswer, startFixedServer, tests } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./cli-login-connections.verifies.ts";

tests(declarations, {
  "login-survives-closed-connections": () =>
    Effect.gen(function* () {
      const host = yield* startFixedServer({}, { resetReusedConnections: true });
      const { url } = host;
      yield* host.answer("/.well-known/oauth-protected-resource/mcp", {
        resource: `${url}/mcp`,
        authorization_servers: [url],
      });
      yield* host.answer("/.well-known/oauth-authorization-server", {
        issuer: url,
        token_endpoint: `${url}/token`,
        registration_endpoint: `${url}/register`,
        device_authorization_endpoint: `${url}/device`,
      });
      yield* host.answer("/register", { client_id: "executor-cli" });
      yield* host.answer("/device", {
        device_code: "device-code",
        user_code: "ABCD-EFGH",
        verification_uri: `${url}/device`,
        expires_in: 600,
        interval: 0,
      });
      const waiting = fixedAnswer(400, { error: "authorization_pending" });
      yield* host.answer(
        "/token",
        answersInTurn([waiting, waiting], {
          access_token: "access",
          refresh_token: "refresh",
          expires_in: 3600,
        }),
      );
      yield* host.answer("/api/context", { organization: "acme", gitOrigins: [] });
      yield* host.answer("/mcp/whoami", {
        organization: null,
        access: { kind: "all" },
        mode: "browser",
      });
      const cli = yield* checkoutCli({ host: url });

      const login = yield* cli.run(["login", "--host", url]);
      const exchanges = yield* host.exchanges;
      expect(exchanges.filter(({ status }) => status === 0)).toEqual([]);
      expect(login.exitCode).toBe(0);
      expect(login.stdout).toContain("Connected to http://<loopback>: every app");
      expect(exchanges.map(({ method, path }) => `${method} ${path}`)).toEqual([
        "GET /.well-known/oauth-protected-resource/mcp",
        "GET /.well-known/oauth-authorization-server",
        "POST /register",
        "POST /device",
        "POST /token",
        "POST /token",
        "POST /token",
        "GET /api/context",
        "GET /mcp/whoami",
      ]);
    }),
});
