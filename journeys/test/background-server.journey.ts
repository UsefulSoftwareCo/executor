import { expect } from "@effect/vitest";
import { freePort, listTools, type ServiceHandle } from "@executor-js/lab";
import { Effect, Exit } from "effect";
import { HttpClient } from "effect/http";
import { journey } from "../src/implementation/harness.ts";
import {
  foreground,
  invalidSetting,
  settings,
  start,
  stop,
} from "../src/journeys/background-server.ts";

const pid = (service: ServiceHandle) =>
  service.registration.pipe(
    Effect.map((registration) => [
      {
        text: String(registration.pid),
        as: "<pid>",
        because: "the background server's process id",
      },
    ]),
  );

journey(start, ({ cli, service }) =>
  Effect.gen(function* () {
    const before = yield* cli.run(["service", "status"]);
    expect(before.stdout).toBe("stopped\n");
    const started = yield* cli.run(["service", "start"]);
    expect(started.exitCode).toBe(0);
    const registration = yield* service.registration;
    expect(started.rawStdout).toBe(`${registration.url}\n`);
    const masked = yield* pid(service);
    const status = yield* cli.run(["service", "status"], { masked });
    expect(status.rawStdout).toBe(
      `${registration.url} (version 0.0.0-dev, process ${registration.pid})\n`,
    );
    const again = yield* cli.run(["service", "start"], { masked });
    expect(again.rawStdout).toBe(`${registration.url}\n`);
    expect(again.stderr).toBe("");
    expect((yield* service.registration).pid).toBe(registration.pid);
  }),
);

journey(stop, ({ cli, service }) =>
  Effect.gen(function* () {
    yield* cli.run(["service", "start"]);
    const first = yield* service.registration;
    const stopped = yield* cli.run(["service", "stop"]);
    expect(stopped.exitCode).toBe(0);
    expect((yield* cli.run(["service", "status"])).stdout).toBe("stopped\n");
    const unreachable = yield* HttpClient.get(`${first.url}/`).pipe(Effect.exit);
    expect(Exit.isFailure(unreachable)).toBe(true);
    const restarted = yield* cli.run(["service", "restart"]);
    expect(restarted.exitCode).toBe(0);
    const second = yield* service.registration;
    expect(restarted.rawStdout).toBe(`${second.url}\n`);
    const status = yield* cli.run(["service", "status"], { masked: yield* pid(service) });
    expect(status.rawStdout).toContain(`${second.url} (version 0.0.0-dev, process ${second.pid})`);
  }),
);

journey(settings, ({ cli, service }) =>
  Effect.gen(function* () {
    yield* cli.run(["service", "start"]);
    const running = yield* service.registration;
    const port = yield* freePort;
    const masked = [{ text: String(port), as: "<port>", because: "a free port the journey chose" }];
    const set = yield* cli.run(["service", "set", "port", String(port)], { masked });
    expect(set.exitCode).toBe(0);
    expect((yield* cli.run(["service", "status"])).stdout).toBe("stopped\n");
    const unreachable = yield* HttpClient.get(`${running.url}/`).pipe(Effect.exit);
    expect(Exit.isFailure(unreachable)).toBe(true);
    const shown = yield* cli.run(["service", "get", "port"], { masked });
    expect(shown.rawStdout).toBe(`${port}\n`);
    const started = yield* cli.run(["service", "start"], { port: "setting", masked });
    expect(started.rawStdout).toBe(`http://127.0.0.1:${port}\n`);
    const unset = yield* cli.run(["service", "unset", "port"], { masked });
    expect(unset.exitCode).toBe(0);
    expect((yield* cli.run(["service", "status"])).stdout).toBe("stopped\n");
    expect((yield* cli.run(["service", "get"])).stdout).toBe("{}\n");
    const registered = yield* service.registration.pipe(Effect.exit);
    expect(Exit.isFailure(registered)).toBe(true);
  }),
);

journey(invalidSetting, ({ cli }) =>
  Effect.gen(function* () {
    const saved = yield* cli.run(["service", "set", "env", "GREETING", "hello"]);
    expect(saved.exitCode).toBe(0);
    const port = yield* cli.run(["service", "set", "port", "abc"]);
    expect(port.exitCode).toBe(1);
    expect(port.stderr).toContain("not abc. Nothing was changed.");
    const unknown = yield* cli.run(["service", "set", "colour", "red"]);
    expect(unknown.exitCode).toBe(1);
    expect(unknown.stderr).toContain('Invalid value for argument <key>: "colour"');
    const missing = yield* cli.run(["service", "set", "env", "GREETING"]);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain("Nothing was changed.");
    const settings = yield* cli.json(yield* cli.run(["service", "get"]));
    expect(settings).toEqual({ env: { GREETING: "hello" } });
  }),
);

journey(foreground, ({ cli, service }) =>
  Effect.gen(function* () {
    const running = yield* cli.start(["serve"], { stderr: "log" });
    expect(yield* running.stdoutUntil("Connect (one use")).toContain("MCP: http://<loopback>/mcp");
    const registration = yield* service.registration;
    const page = yield* HttpClient.get(`${registration.url}/`);
    expect(page.status).toBe(200);
    const tools = yield* listTools(`${registration.url}/mcp`, yield* service.apiKey);
    expect(tools).toContain("skills");
    const stopped = yield* running.stop;
    expect(stopped.exitCode).toBe(130);
    const after = yield* HttpClient.get(`${registration.url}/`).pipe(Effect.exit);
    expect(Exit.isFailure(after)).toBe(true);
    expect((yield* cli.run(["service", "status"])).stdout).toBe("stopped\n");
  }),
);
