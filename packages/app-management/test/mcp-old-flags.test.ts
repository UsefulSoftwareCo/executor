import { expect } from "@effect/vitest";
import {
  checkoutCli,
  fixedAnswer,
  type FixedRequest,
  startFixedServer,
  tests,
  unanswered,
} from "@executor-js/lab";
import { Effect } from "effect";
import declarations from "./mcp-old-flags.verifies.ts";

const environment = { EXECUTOR_ACCESS_TOKEN: "pasted-token" };
const answersIn = (mode: string) => ({ organization: null, access: { kind: "all" }, mode });

const initialized = {
  jsonrpc: "2.0",
  id: 0,
  result: {
    protocolVersion: "2025-06-18",
    capabilities: { tools: {} },
    serverInfo: { name: "host", version: "1.0.0" },
  },
};

const host = (mode: string) =>
  Effect.gen(function* () {
    const server = yield* startFixedServer({}, { name: "host", recordBodies: true });
    yield* server.answer("/.well-known/oauth-protected-resource/mcp", {
      resource: `${server.url}/mcp`,
      authorization_servers: [server.url],
    });
    yield* server.answer("/.well-known/oauth-authorization-server", {
      issuer: server.url,
      token_endpoint: `${server.url}/token`,
      registration_endpoint: `${server.url}/register`,
      device_authorization_endpoint: `${server.url}/device`,
    });
    yield* server.answer("/mcp/whoami", answersIn(mode));
    yield* server.answer("/mcp", initialized);
    return { server, cli: yield* checkoutCli({ host: server.url }) };
  });

const askingFlags = [
  ["--elicitation-mode", "browser"],
  ["--elicitation-mode=model"],
  ["--mode", "passthrough"],
  ["--mode=passthrough"],
];
const silentFlags = [
  ["--mode", "codemode"],
  ["--scope", "/projects/garden"],
  ["--scope=/projects/garden"],
  ["--no-artifacts"],
  ["--no-artifacts=false"],
  ["--search-tools"],
  ["--search-tools", "false"],
];
const everyFlag = [
  "--scope",
  "/projects/garden",
  "--elicitation-mode",
  "browser",
  "--no-artifacts",
  "--search-tools",
  "--mode=codemode",
];
const folder =
  "Executor 2 does not use the Executor 1 setup of the folder /projects/garden, which --scope names.";

tests(declarations, {
  "each-flag-accepted": () =>
    Effect.gen(function* () {
      const { cli } = yield* host("browser");
      const accepted: ReadonlyArray<readonly [ReadonlyArray<string>, string]> = [
        [["--scope", "/projects/garden"], `--scope has no effect in Executor 2. ${folder}`],
        [["--scope=/projects/garden"], `--scope has no effect in Executor 2. ${folder}`],
        [["--no-artifacts"], "--no-artifacts has no effect in Executor 2."],
        [["--search-tools"], "--search-tools has no effect in Executor 2."],
        [["--mode", "codemode"], ""],
        [["--mode=codemode"], ""],
        ...askingFlags.map((flags) => [flags, ""] as const),
        [
          everyFlag,
          `--scope, --no-artifacts, --search-tools have no effect in Executor 2. ${folder}`,
        ],
      ];
      for (const [flags, said] of accepted) {
        const ran = yield* cli.run(["mcp", ...flags], { environment });
        expect(ran.stderr.trim()).toBe(said === "" ? "" : `executor mcp: ${said}`);
        expect(ran.stdout).toBe("");
        expect(ran.exitCode).toBe(0);
      }
      const told = yield* cli.mcp(["mcp", ...everyFlag], {
        environment: { ...environment, EXECUTOR_AGENT_NOTICE: "Two versions are here." },
      });
      expect(told.instructions).toContain(`Two versions are here. ${folder}`);
      yield* told.close;
    }),
  "loose-host-refused": () =>
    Effect.gen(function* () {
      const { cli, server } = yield* host("automatic");
      const refused = (flags: ReadonlyArray<string>, setting: string) =>
        Effect.gen(function* () {
          const ran = yield* cli.run(["mcp", ...flags], { environment });
          expect(ran.exitCode).toBe(1);
          expect(ran.stderr).toContain(`has them set to "${setting}"`);
          expect(ran.stdout).toBe("");
        });
      for (const flags of [...askingFlags, ...silentFlags, everyFlag])
        yield* refused(flags, "Automatic");
      yield* server.answer("/mcp/whoami", answersIn("native"));
      yield* refused(["--mode", "passthrough"], "In your client");
      yield* server.answer("/mcp/whoami", answersIn("model"));
      yield* refused(["--elicitation-mode", "browser"], "Through your agent");
      expect(yield* server.requested).not.toContain("POST /mcp");
    }),
  "loosened-while-running": () =>
    Effect.gen(function* () {
      const { cli, server } = yield* host("model");
      const agent = yield* cli.mcp(["mcp", "--elicitation-mode", "model"], { environment });
      expect(agent.connected).toBe(true);
      const posts = Effect.map(
        server.requested,
        (requested) => requested.filter((request) => request === "POST /mcp").length,
      );
      yield* server.answer("/mcp/whoami", answersIn("automatic"));
      const before = yield* posts;
      const refused = yield* Effect.flip(agent.call("call", {}));
      expect(refused.detail).toContain('has them set to "Automatic"');
      expect(yield* posts).toBe(before);
      yield* agent.close;
    }),
  "leaves-quietly": () =>
    Effect.gen(function* () {
      const { cli, server } = yield* host("model");
      let opened = () => {};
      const listening = new Promise<void>((resolve) => {
        opened = resolve;
      });
      yield* server.answer("/mcp", ({ method, body }: FixedRequest) => {
        if (method === "GET") {
          opened();
          return unanswered;
        }
        return JSON.stringify(body).includes('"initialize"') ? initialized : fixedAnswer(202, "");
      });
      const agent = yield* cli.mcp(["mcp", "--elicitation-mode", "model"], { environment });
      yield* Effect.promise(() => listening);
      const ended = yield* agent.close;
      expect(ended.stderr).toBe("");
      expect(ended.exitCode).toBe(0);
    }),
  "output-is-mcp-only": () =>
    Effect.gen(function* () {
      const { cli } = yield* host("model");
      const refused: ReadonlyArray<readonly [ReadonlyArray<string>, number, string]> = [
        [["--help"], 0, "executor mcp"],
        [["--unknown"], 1, "Unrecognized flag: --unknown"],
        [["--elicitation-mode", "always"], 1, "Invalid value for flag --elicitation-mode"],
        [["--host", "http://127.0.0.1:1"], 1, "Could not read this host's sign-in settings."],
      ];
      for (const [flags, exitCode, said] of refused) {
        const ran = yield* cli.run(["mcp", ...flags], { environment });
        expect(ran.stderr).toContain(said);
        expect(ran.stdout).toBe("");
        expect(ran.exitCode).toBe(exitCode);
      }
    }),
  "executor-1-commands-named": () =>
    Effect.gen(function* () {
      const cli = yield* checkoutCli({ host: "http://127.0.0.1:1" });
      for (const command of [
        ["tools", "sources"],
        ["daemon", "run"],
        ["server"],
        ["service", "install"],
      ]) {
        const ran = yield* cli.run(command);
        expect(ran.exitCode).toBe(1);
        expect(ran.stdout).toBe("");
        expect(ran.stderr).toMatch(
          /^executor [a-z ]+ is an Executor 1 command, and this is Executor \S+, which does not have it\. To run it with Executor 1: npx executor@1 [a-z ]+\n$/u,
        );
        expect(ran.stderr).toContain(command[0]);
      }
      const typo = yield* cli.run(["toolz"]);
      expect(typo.exitCode).toBe(1);
      expect(typo.stderr).toContain('Unknown subcommand "toolz" for "executor"');
      expect(typo.stderr).not.toContain("Executor 1");
    }),
});
