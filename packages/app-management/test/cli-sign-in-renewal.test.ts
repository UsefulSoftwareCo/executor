import { expect } from "@effect/vitest";
import {
  checkoutCli,
  fixedAnswer,
  lockedSignInStore,
  startFixedServer,
  tests,
} from "@executor-js/lab";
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
  "profiles-stay-separate": () =>
    Effect.gen(function* () {
      const { host, cli, renewals } = yield* signedIn;
      yield* host.answer("/api/context", { organization: "work" });
      yield* host.answer("/api/organizations/work/apps", []);
      yield* host.answer("/token", renewedBeforeEveryUse("work"));
      expect((yield* cli.run(["login", "--profile", "work"])).exitCode).toBe(0);
      const profiles = yield* cli.run(["profiles"], { host: "none" });
      expect(yield* cli.json(profiles)).toEqual([
        { name: "default", active: false, organization: null, host: "http://<loopback>" },
        { name: "work", active: true, organization: "work", host: "http://<loopback>" },
      ]);
      expect(profiles.stdout).not.toContain("access-work");
      expect(profiles.stdout).not.toContain("refresh-work");

      yield* host.answer("/token", renewedBeforeEveryUse("personal"));
      const personal = yield* cli.run(["whoami", "--profile", "default"], {
        environment: { EXECUTOR_PROFILE: "work" },
      });
      expect(personal.exitCode).toBe(0);
      expect(yield* cli.json(personal)).toMatchObject({ profile: "default" });
      expect((yield* renewals).map(presented)[0]).toBe("refresh-first");

      yield* host.answer("/token", renewedBeforeEveryUse("updated-work"));
      const apps = yield* cli.run(["apps", "list"]);
      expect(apps.exitCode).toBe(0);
      expect((yield* renewals).map(presented).at(-1)).toBe("refresh-work");
      yield* host.answer("/git/work/example.git/info/refs", fixedAnswer(401, {}));
      yield* host.answer("/token", renewedBeforeEveryUse("git-work"));
      const clone = yield* cli.git(["clone", `${host.url}/git/work/example.git`]);
      expect(clone.exitCode).toBe(128);
      expect((yield* renewals).map(presented).at(-1)).toBe("refresh-updated-work");
      expect((yield* cli.run(["switch", "default"])).exitCode).toBe(0);
      yield* host.answer("/token", fixedAnswer(400, { error: "invalid_grant" }));
      const start = (yield* renewals).length;
      for (const command of ["search", "mcp"]) {
        const refused = yield* cli.run([command, "--profile", "work"]);
        expect(refused.exitCode).toBe(1);
        expect(refused.stderr).toContain("executor login --host http://<loopback> --profile work");
      }
      expect((yield* renewals).slice(start).map(presented)).toEqual([
        "refresh-git-work",
        "refresh-git-work",
      ]);
      yield* host.answer("/token", issued("final-work", 3600));
      const work = yield* cli.run(["whoami"], { environment: { EXECUTOR_PROFILE: "work" } });
      expect(work.exitCode).toBe(0);
      expect(yield* cli.json(work)).toMatchObject({ profile: "work" });
      expect((yield* renewals).map(presented).at(-1)).toBe("refresh-git-work");

      const before = (yield* host.requested).length;
      expect((yield* cli.run(["switch", "missing"])).exitCode).toBe(1);
      expect((yield* cli.run(["apps", "list", "--profile", "missing"])).exitCode).toBe(1);
      const missing = yield* cli.run(["search", "--profile", "missing"], {
        environment: { EXECUTOR_API_KEY: "unrelated" },
      });
      expect(missing.exitCode).toBe(1);
      expect((yield* host.requested).length).toBe(before);
      yield* host.answer("/token", issued("final-personal", 3600));
      expect((yield* cli.run(["whoami"])).exitCode).toBe(0);
      expect((yield* renewals).map(presented).at(-1)).toBe("refresh-personal");

      expect((yield* cli.run(["logout"])).exitCode).toBe(0);
      expect((yield* cli.run(["whoami"])).exitCode).toBe(1);
      expect((yield* cli.run(["whoami", "--profile", "default"])).exitCode).toBe(1);
      expect((yield* cli.run(["switch", "work"], { host: "none" })).exitCode).toBe(0);
      expect((yield* cli.run(["apps", "list"])).exitCode).toBe(0);
      expect((yield* cli.run(["logout", "--profile", "work"])).exitCode).toBe(0);
    }),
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
  "locked-store-does-not-hang": () =>
    Effect.gen(function* () {
      const { host, cli } = yield* signedIn;
      const locked = { environment: yield* lockedSignInStore };

      const login = yield* cli.run(["login", "--host", host.url], locked);
      expect(login.exitCode).toBe(0);
      expect(login.stderr).toContain("The system credential store is locked");
      expect((yield* cli.run(["whoami"], locked)).exitCode).toBe(0);

      const logout = yield* cli.run(["logout"], locked);
      expect(logout.exitCode).toBe(1);
      expect(logout.stderr).toContain("could not read the system credential store");
      expect((yield* cli.run(["whoami"], locked)).exitCode).toBe(1);
    }),
});
