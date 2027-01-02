import { expect } from "@effect/vitest";
import {
  checkoutCli,
  fixedAnswer,
  startFixedServer,
  tests,
  type FixedServer,
} from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./cli-header-env.verifies.ts";

const serviceToken = {
  "CF-Access-Client-Id": "client-id.access",
  "CF-Access-Client-Secret": "client-secret-value",
};
const variables = {
  CF_ACCESS_CLIENT_ID: "client-id.access",
  CF_ACCESS_CLIENT_SECRET: "client-secret-value",
};
const headerEnv = [
  "--header-env",
  "CF-Access-Client-Id=CF_ACCESS_CLIENT_ID",
  "--header-env",
  "CF-Access-Client-Secret=CF_ACCESS_CLIENT_SECRET",
];

const proxiedHost = (other?: FixedServer) =>
  Effect.gen(function* () {
    const host = yield* startFixedServer(
      {},
      { name: "host", recordBodies: true, requiredHeaders: serviceToken },
    );
    const endpoints = other ?? host;
    const { url } = endpoints;
    yield* host.answer("/.well-known/oauth-protected-resource/mcp", {
      resource: `${url}/mcp`,
      authorization_servers: [url],
    });
    yield* endpoints.answer("/.well-known/oauth-authorization-server", {
      issuer: url,
      token_endpoint: `${url}/token`,
      registration_endpoint: `${url}/register`,
      device_authorization_endpoint: `${url}/device`,
    });
    yield* endpoints.answer("/register", { client_id: "executor-cli" });
    yield* endpoints.answer("/device", {
      device_code: "device-code",
      user_code: "ABCD-EFGH",
      verification_uri: `${url}/device`,
      expires_in: 600,
      interval: 0,
    });
    yield* endpoints.answer("/token", {
      access_token: "access",
      refresh_token: "refresh",
      expires_in: 60,
    });
    yield* host.answer("/api/context", { organization: "acme", gitOrigins: [] });
    yield* host.answer("/api/organizations/acme/apps", []);
    yield* endpoints.answer("/mcp/whoami", {
      organization: null,
      access: { kind: "all" },
      mode: "browser",
    });
    const refused = host.exchanges.pipe(
      Effect.map((exchanges) => exchanges.filter((exchange) => exchange.status === 403)),
    );
    return { host, refused };
  });

tests(declarations, {
  "login-saves-header-variables": () =>
    Effect.gen(function* () {
      const { host, refused } = yield* proxiedHost();
      const cli = yield* checkoutCli({ host: host.url });

      const login = yield* cli.run(["login", "--host", host.url, ...headerEnv], {
        environment: variables,
      });
      expect(login.exitCode, login.stderr).toBe(0);
      expect(yield* host.requested).toEqual(
        expect.arrayContaining([
          "POST /device",
          "POST /token",
          "GET /api/context",
          "GET /mcp/whoami",
        ]),
      );

      const whoami = yield* cli.run(["whoami"], { environment: variables });
      expect(whoami.exitCode, whoami.stderr).toBe(0);
      const list = yield* cli.run(["apps", "list"], { environment: variables });
      expect(list.exitCode, list.stderr).toBe(0);
      expect(yield* cli.json(list)).toEqual([]);
      expect(yield* refused).toEqual([]);

      const rotated = yield* cli.run(["apps", "list"], {
        environment: { ...variables, CF_ACCESS_CLIENT_SECRET: "rotated-secret" },
      });
      expect(rotated.exitCode, rotated.stderr).toBe(1);
      expect((yield* refused).length).toBeGreaterThan(0);
      expect(rotated.stdout + rotated.stderr).not.toContain("rotated-secret");

      const logout = yield* cli.run(["logout"]);
      expect(logout.exitCode, logout.stderr).toBe(0);
      const after = yield* cli.run(["apps", "list", "--organization", "acme"], {
        environment: { ...variables, EXECUTOR_ACCESS_TOKEN: "pasted-token" },
      });
      expect(after.exitCode, after.stderr).toBe(1);
      expect(after.stdout + after.stderr).toContain("HTTP 403");
    }),
  "headers-stay-on-host": () =>
    Effect.gen(function* () {
      const other = yield* startFixedServer(
        {},
        {
          requiredHeaders: {
            "CF-Access-Client-Id": undefined,
            "CF-Access-Client-Secret": undefined,
          },
        },
      );
      const { host, refused } = yield* proxiedHost(other);
      const cli = yield* checkoutCli({ host: host.url });
      const login = yield* cli.run(["login", "--host", host.url, ...headerEnv], {
        environment: variables,
      });
      expect(login.exitCode, login.stderr).toBe(0);
      const whoami = yield* cli.run(["whoami"], { environment: variables });
      expect(whoami.exitCode, whoami.stderr).toBe(0);
      expect(yield* refused).toEqual([]);
      const requests = yield* other.requested;
      expect(requests).toContain("POST /register");
      expect(requests).toContain("POST /device");
      expect(requests).toContain("GET /mcp/whoami");
      expect(requests.filter((request) => request === "POST /token").length).toBeGreaterThan(1);
      expect((yield* other.exchanges).map(({ status }) => status)).toEqual(requests.map(() => 200));
    }),
  "headers-stop-at-redirects": () =>
    Effect.gen(function* () {
      const elsewhere = yield* startFixedServer({}, { otherwise: fixedAnswer(200, {}) });
      const { host, refused } = yield* proxiedHost();
      const cli = yield* checkoutCli({ host: host.url });
      const login = yield* cli.run(["login", "--host", host.url, ...headerEnv], {
        environment: variables,
      });
      expect(login.exitCode, login.stderr).toBe(0);
      const pasted = { ...variables, EXECUTOR_ACCESS_TOKEN: "pasted-token" };
      const commands = [
        { path: "/api/organizations/acme/apps", args: ["apps", "list", "--organization", "acme"] },
        { path: "/mcp/whoami", args: ["whoami"] },
        { path: "/mcp", args: ["search", "anything"] },
        { path: "/.well-known/oauth-protected-resource/mcp", args: ["whoami"] },
      ];
      for (const { path, args } of commands) {
        yield* host.answer(path, fixedAnswer(307, {}, { location: `${elsewhere.url}${path}` }));
        const redirected = yield* cli.run(args, { environment: pasted });
        expect(redirected.exitCode, `${path}: ${redirected.stderr}`).toBe(1);
      }
      const asked = (yield* host.exchanges).filter(({ status }) => status === 307);
      expect([...new Set(asked.map(({ path }) => path))]).toEqual(commands.map(({ path }) => path));
      expect(yield* refused).toEqual([]);
      expect(yield* elsewhere.requested).toEqual([]);
    }),
  "header-env-for-one-command": () =>
    Effect.gen(function* () {
      const { host, refused } = yield* proxiedHost();
      const cli = yield* checkoutCli({ host: host.url });
      const pasted = { ...variables, EXECUTOR_ACCESS_TOKEN: "pasted-token" };

      const passed = yield* cli.run(["apps", "list", "--organization", "acme", ...headerEnv], {
        environment: pasted,
      });
      expect(passed.exitCode, passed.stderr).toBe(0);
      expect(yield* cli.json(passed)).toEqual([]);
      expect(yield* refused).toEqual([]);

      const without = yield* cli.run(["apps", "list", "--organization", "acme"], {
        environment: pasted,
      });
      expect(without.exitCode, without.stderr).toBe(1);
      expect(without.stdout + without.stderr).toContain("HTTP 403");
    }),
  "unset-header-variable-refused": () =>
    Effect.gen(function* () {
      const { host } = yield* proxiedHost();
      const cli = yield* checkoutCli({ host: host.url });
      const login = yield* cli.run(["login", "--host", host.url, ...headerEnv], {
        environment: variables,
      });
      expect(login.exitCode, login.stderr).toBe(0);
      const before = (yield* host.requested).length;

      const unset = yield* cli.run(["whoami"], {
        environment: { CF_ACCESS_CLIENT_ID: variables.CF_ACCESS_CLIENT_ID },
      });
      expect(unset.exitCode, unset.stderr).toBe(1);
      expect(unset.stdout + unset.stderr).toContain("HeaderVariableUnset");
      expect(unset.stdout + unset.stderr).toContain("The CF-Access-Client-Secret header for");
      expect(unset.stdout + unset.stderr).toContain("CF_ACCESS_CLIENT_SECRET, which is not set");

      for (const header of ["Last-Event-ID", "authorization", "Mcp-Session-Id"]) {
        const reserved = yield* cli.run(
          ["whoami", "--header-env", `${header}=CF_ACCESS_CLIENT_ID`],
          { environment: variables },
        );
        expect(reserved.exitCode, `${header}: ${reserved.stderr}`).not.toBe(0);
        expect(reserved.stdout + reserved.stderr).toContain(
          `the CLI sets the ${header} header itself`,
        );
      }
      expect((yield* host.requested).length).toBe(before);
    }),
});
