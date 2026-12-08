import { expect } from "@effect/vitest";
import { checkoutCli, fixedAnswer, startFixedServer, tests } from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./cli-sign-in-renewal.verifies.ts";

const issued = (name: string, expiresIn: number) => ({
  access_token: `access-${name}`,
  refresh_token: `refresh-${name}`,
  expires_in: expiresIn,
});
const renewedBeforeEveryUse = (name: string) => issued(name, 60);

const signedIn = Effect.gen(function* () {
  const host = yield* startFixedServer({}, { name: "host", recordBodies: true });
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
  yield* host.answer("/token", renewedBeforeEveryUse("first"));
  yield* host.answer("/mcp/whoami", {
    organization: null,
    access: { kind: "all" },
    mode: "browser",
  });
  const cli = yield* checkoutCli({ host: url });
  const login = yield* cli.run(["login", "--host", url]);
  expect(login.exitCode).toBe(0);
  const renewals = Effect.gen(function* () {
    const exchanges = yield* host.exchanges;
    return exchanges.filter(
      (exchange) =>
        exchange.path === "/token" &&
        typeof exchange.requestBody === "object" &&
        exchange.requestBody !== null &&
        Reflect.get(exchange.requestBody, "grant_type") === "refresh_token",
    );
  });
  return { host, cli, renewals };
});

const presented = (exchange: { readonly requestBody?: unknown }) =>
  typeof exchange.requestBody === "object" && exchange.requestBody !== null
    ? Reflect.get(exchange.requestBody, "refresh_token")
    : undefined;

tests(declarations, {
  "next-command-uses-renewed-sign-in": () =>
    Effect.gen(function* () {
      const { host, cli, renewals } = yield* signedIn;
      yield* host.answer("/token", renewedBeforeEveryUse("second"));
      const first = yield* cli.run(["whoami"]);
      expect(first.exitCode).toBe(0);
      expect((yield* renewals).map(presented)[0]).toBe("refresh-first");

      yield* host.answer("/token", renewedBeforeEveryUse("third"));
      const before = (yield* renewals).length;
      const second = yield* cli.run(["whoami"]);
      expect(second.exitCode).toBe(0);
      expect((yield* renewals).slice(before).map(presented)[0]).toBe("refresh-second");
    }),
  "refused-renewal-asks-for-login": () =>
    Effect.gen(function* () {
      const { host, cli } = yield* signedIn;
      yield* host.answer(
        "/token",
        fixedAnswer(400, { error: "invalid_grant", error_description: "invalid refresh token" }),
      );
      const refused = yield* cli.run(["whoami"]);
      expect(refused.exitCode).toBe(1);
      expect(refused.stdout + refused.stderr).toContain("Run executor login --host");

      yield* host.answer("/token", renewedBeforeEveryUse("again"));
      const login = yield* cli.run(["login", "--host", host.url]);
      expect(login.exitCode).toBe(0);
      const recovered = yield* cli.run(["whoami"]);
      expect(recovered.exitCode).toBe(0);
    }),
  "failed-renewal-keeps-sign-in": () =>
    Effect.gen(function* () {
      const { host, cli } = yield* signedIn;
      yield* host.answer("/token", fixedAnswer(503, { error: "temporarily_unavailable" }));
      const failed = yield* cli.run(["whoami"]);
      expect(failed.exitCode).toBe(1);
      expect(failed.stdout + failed.stderr).toContain("HTTP 503");
      expect(failed.stdout + failed.stderr).not.toContain("executor login");

      yield* host.answer("/token", renewedBeforeEveryUse("second"));
      const recovered = yield* cli.run(["whoami"]);
      expect(recovered.exitCode).toBe(0);
    }),
});
