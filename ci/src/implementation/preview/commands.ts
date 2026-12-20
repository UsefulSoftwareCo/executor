import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import http from "node:http";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { listTools } from "@executor-js/lab";
import { Console, Effect, FileSystem, Option, Schema } from "effect";
import {
  HostEvent,
  type HostReady,
  PreviewFailed,
  PreviewName,
  type PreviewSettings,
  PreviewState,
  type Surface,
  surfaces,
  tailnetPorts,
  unitName,
} from "../../contracts/preview.ts";
import { readApiKey } from "./agents.ts";
import { type PreviewLayout, type SettingFlags, previewLayout, resolveSettings } from "./layout.ts";
import { probeModelAccess, readModelAccess } from "./model.ts";
import { run, runChecked } from "./run.ts";
import { type ServeEntry, serveAdd, serveEntries, serveRemove, tailnet } from "./tailscale.ts";
import { ensureTool, toolInstalled, toolPath } from "./tools.ts";

const ciCli = (checkout: string) => join(checkout, "ci/src/cli.ts");

const scopeUnit = (name: string) => `${unitName(name)}.scope`;

const links = (state: PreviewState) => {
  const origin = (surface: Surface) => `https://${state.hostname}:${state.tailnet[surface]}`;
  return {
    home: origin("home"),
    app: `${origin("home")}/open`,
    terminal: origin("terminal"),
    opencode: origin("opencode"),
  };
};

const printLinks = (state: PreviewState) =>
  Effect.gen(function* () {
    const link = links(state);
    yield* Console.log(`Preview ${state.name} (${state.commit.slice(0, 12)})`);
    yield* Console.log(`  Home:        ${link.home}`);
    yield* Console.log(`  App:         ${link.app}`);
    yield* Console.log(`  Claude Code: ${link.terminal}`);
    yield* Console.log(`  opencode:    ${link.opencode}`);
    yield* Console.log(`  Remove:      bun run ci preview down ${state.name}`);
  });

const readState = (layout: PreviewLayout) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const exists = yield* fs.exists(layout.state).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return Option.none<PreviewState>();
    const text = yield* fs.readFileString(layout.state);
    return Option.some(
      yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PreviewState))(text),
    );
  }).pipe(
    Effect.mapError(
      () => new PreviewFailed({ step: "read state", detail: `${layout.state} is unreadable` }),
    ),
  );

const scopeActive = (name: string) =>
  run("systemctl", ["--user", "is-active", scopeUnit(name)]).pipe(
    Effect.map((result) => result.stdout.trim() === "active"),
  );

const ours = (entry: ServeEntry, state: PreviewState) =>
  surfaces.some(
    (surface) =>
      entry.port === state.tailnet[surface] &&
      entry.proxy === `http://127.0.0.1:${state.loopback[surface]}`,
  );

const gatewayRequest = (port: number, path: string, headers: Record<string, string>) =>
  Effect.callback<{ status: number; location: string | undefined }, PreviewFailed>((resume) => {
    const request = http.request(
      { host: "127.0.0.1", port, path, method: "GET", headers },
      (response) => {
        response.resume();
        resume(
          Effect.succeed({
            status: response.statusCode ?? 0,
            location: response.headers.location,
          }),
        );
      },
    );
    request.setTimeout(15_000, () => request.destroy(new Error("timed out")));
    request.on("error", (error) =>
      resume(Effect.fail(new PreviewFailed({ step: "gateway request", detail: error.message }))),
    );
    request.end();
  });

const memoryBytes = (name: string) =>
  run("systemctl", ["--user", "show", scopeUnit(name), "-p", "MemoryCurrent", "--value"]).pipe(
    Effect.map((result) => Number(result.stdout.trim())),
    Effect.map((value) => (Number.isFinite(value) ? value : undefined)),
  );

const gigabytes = (bytes: number | undefined) =>
  bytes === undefined ? "unknown" : `${(bytes / 1024 ** 3).toFixed(2)} GB`;

const launchHost = (options: {
  readonly name: string;
  readonly checkout: string;
  readonly layout: PreviewLayout;
  readonly settings: PreviewSettings;
  readonly hostname: string;
  readonly owner: string;
  readonly ports: Readonly<Record<Surface, number>>;
  readonly build: boolean;
}) =>
  Effect.callback<HostReady, PreviewFailed>((resume) => {
    const log = openSync(join(options.layout.logs, "host.log"), "a", 0o600);
    const child = spawn(
      "systemd-run",
      [
        "--user",
        "--scope",
        "--quiet",
        "--collect",
        `--unit=${unitName(options.name)}`,
        `--description=Executor preview ${options.name}`,
        "-p",
        `CPUWeight=${options.settings.cpuWeight}`,
        "-p",
        `MemoryMax=${options.settings.memoryMaxGigabytes}G`,
        "-p",
        "Delegate=yes",
        "--",
        "node",
        ciCli(options.checkout),
        "preview",
        "host",
        "--name",
        options.name,
        "--checkout",
        options.checkout,
        "--hostname",
        options.hostname,
        "--owner",
        options.owner,
        "--ports",
        surfaces.map((surface) => options.ports[surface]).join(","),
        ...(options.build ? [] : ["--skip-build"]),
      ],
      { detached: true, cwd: options.checkout, stdio: ["ignore", log, log, "pipe"] },
    );
    const channel = child.stdio[3];
    let settled = false;
    const finish = (effect: Effect.Effect<HostReady, PreviewFailed>) => {
      if (settled) return;
      settled = true;
      child.unref();
      channel?.destroy();
      resume(effect);
    };
    child.on("error", (error) =>
      finish(Effect.fail(new PreviewFailed({ step: "systemd-run", detail: error.message }))),
    );
    child.on("exit", (code) =>
      finish(
        Effect.fail(
          new PreviewFailed({
            step: "host",
            detail: `exited with ${code} before it was ready; see ${join(options.layout.logs, "host.log")}`,
          }),
        ),
      ),
    );
    if (!(channel instanceof Readable)) {
      finish(Effect.fail(new PreviewFailed({ step: "host", detail: "no ready channel" })));
      return;
    }
    const lines = createInterface({ input: channel });
    lines.on("line", (line) => {
      const event = Schema.decodeUnknownOption(Schema.fromJsonString(HostEvent))(line);
      if (Option.isNone(event)) return;
      if (event.value.event === "ready") finish(Effect.succeed(event.value));
      else
        finish(
          Effect.fail(
            new PreviewFailed({
              step: event.value.step,
              detail: `${event.value.detail}; logs in ${options.layout.logs}`,
            }),
          ),
        );
    });
  });

const commitOf = (checkout: string) =>
  Effect.gen(function* () {
    const head = yield* runChecked("git rev-parse", "git", ["-C", checkout, "rev-parse", "HEAD"]);
    const status = yield* runChecked("git status", "git", [
      "-C",
      checkout,
      "status",
      "--porcelain",
    ]);
    return `${head.stdout.trim()}${status.stdout.trim() === "" ? "" : "+dirty"}`;
  });

const defaultCheckout = runChecked("git rev-parse", "git", ["rev-parse", "--show-toplevel"]).pipe(
  Effect.map((result) => result.stdout.trim()),
);

const defaultName = (checkout: string) =>
  basename(checkout)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 31) || "preview";

const healthy = (state: PreviewState, layout: PreviewLayout) =>
  Effect.gen(function* () {
    if (!(yield* scopeActive(state.name))) return false;
    const entries = yield* serveEntries;
    const served = surfaces.every((surface) =>
      entries.some(
        (entry) =>
          entry.port === state.tailnet[surface] &&
          entry.proxy === `http://127.0.0.1:${state.loopback[surface]}`,
      ),
    );
    if (!served) return false;
    const home = yield* gatewayRequest(state.loopback.home, "/", {
      "tailscale-user-login": state.owner,
    }).pipe(Effect.orElseSucceed(() => ({ status: 0, location: undefined })));
    return home.status === 200 && layout.root !== "";
  });

const removePreview = (name: string, settings: PreviewSettings, keepFiles = false) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const layout = previewLayout(settings.stateRoot, name);
    const removed: Array<string> = [];
    const state = yield* readState(layout).pipe(
      Effect.orElseSucceed(() => Option.none<PreviewState>()),
    );
    const entries = Option.isNone(state) ? [] : yield* serveEntries;
    for (const entry of entries.filter((candidate) =>
      Option.isSome(state) ? ours(candidate, state.value) : false,
    )) {
      if (entry.funnel) {
        yield* Console.error(
          `Port ${entry.port} has Funnel on; leaving it for a person to inspect.`,
        );
        continue;
      }
      yield* serveRemove(entry.port);
      removed.push(`serve :${entry.port}`);
    }
    const tmux = yield* run("tmux", ["-L", unitName(name), "kill-server"]);
    if (tmux.code === 0) removed.push(`tmux -L ${unitName(name)}`);
    const tmuxSocket = join(
      process.env.TMUX_TMPDIR ?? "/tmp",
      `tmux-${process.getuid?.() ?? ""}`,
      unitName(name),
    );
    if (yield* fs.exists(tmuxSocket).pipe(Effect.orElseSucceed(() => false))) {
      yield* fs.remove(tmuxSocket).pipe(Effect.ignore);
      removed.push(`tmux socket ${tmuxSocket}`);
    }
    const loaded = yield* run("systemctl", ["--user", "status", scopeUnit(name), "--no-pager"]);
    if (loaded.code !== 4) {
      yield* run("systemctl", ["--user", "stop", scopeUnit(name)]);
      yield* run("systemctl", ["--user", "reset-failed", scopeUnit(name)]);
      removed.push(`scope ${scopeUnit(name)}`);
    }
    if (!keepFiles && (yield* fs.exists(layout.root).pipe(Effect.orElseSucceed(() => false)))) {
      yield* fs
        .remove(layout.root, { recursive: true })
        .pipe(
          Effect.mapError(
            (error) => new PreviewFailed({ step: "remove directory", detail: error.message }),
          ),
        );
      removed.push(`directory ${layout.root}`);
    }
    return removed;
  });

const chooseSlot = (settings: PreviewSettings, taken: ReadonlySet<number>) =>
  Effect.gen(function* () {
    for (let slot = 0; slot < settings.slots; slot++) {
      const ports = tailnetPorts(settings.portBase, slot);
      if (Object.values(ports).every((port) => !taken.has(port))) return ports;
    }
    return yield* new PreviewFailed({
      step: "ports",
      detail: `all ${settings.slots} slots from port ${settings.portBase} are in use; run preview list, or raise PREVIEW_SLOTS`,
    });
  });

const allStates = (settings: PreviewSettings) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const exists = yield* fs.exists(settings.stateRoot).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return [];
    const names = yield* fs
      .readDirectory(settings.stateRoot)
      .pipe(Effect.orElseSucceed((): Array<string> => []));
    const states: Array<PreviewState> = [];
    for (const name of names.toSorted()) {
      const state = yield* readState(previewLayout(settings.stateRoot, name)).pipe(
        Effect.orElseSucceed(() => Option.none<PreviewState>()),
      );
      if (Option.isSome(state)) states.push(state.value);
    }
    return states;
  });

export interface UpInput {
  readonly name: Option.Option<string>;
  readonly checkout: Option.Option<string>;
  readonly build: boolean;
  readonly flags: SettingFlags;
}

export const up = (input: UpInput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const started = Date.now();
    const settings = yield* resolveSettings(input.flags);
    const checkout = Option.isSome(input.checkout) ? input.checkout.value : yield* defaultCheckout;
    const name = yield* Schema.decodeUnknownEffect(PreviewName)(
      Option.getOrElse(input.name, () => defaultName(checkout)),
    ).pipe(
      Effect.mapError(
        () =>
          new PreviewFailed({
            step: "name",
            detail: "use 1 to 31 lowercase letters, digits or dashes",
          }),
      ),
    );
    const layout = previewLayout(settings.stateRoot, name);
    const net = yield* tailnet;
    const existing = yield* readState(layout).pipe(
      Effect.tapError((error) => Console.log(`${error.message}; replacing it.`)),
      Effect.orElseSucceed(() => Option.none<PreviewState>()),
    );
    if (Option.isSome(existing)) {
      if (yield* healthy(existing.value, layout)) {
        yield* Console.log(`Preview ${name} is already running.`);
        yield* printLinks(existing.value);
        return;
      }
      yield* Console.log(`Preview ${name} exists but is not healthy; replacing it.`);
    }
    yield* removePreview(name, settings);

    yield* ensureTool("ttyd");
    yield* ensureTool("opencode");
    const others = yield* allStates(settings);
    const entries = yield* serveEntries;
    const taken = new Set([
      ...entries.map((entry) => entry.port),
      ...others.flatMap((state) => Object.values(state.tailnet)),
    ]);
    const ports = yield* chooseSlot(settings, taken);
    yield* fs.makeDirectory(layout.logs, { recursive: true, mode: 0o700 });
    const commit = yield* commitOf(checkout);

    yield* Console.log(
      `Starting preview ${name} from ${checkout}${input.build ? " (building first)" : ""}…`,
    );
    const ready = yield* launchHost({
      name,
      checkout,
      layout,
      settings,
      hostname: net.hostname,
      owner: net.owner,
      ports,
      build: input.build,
    }).pipe(
      Effect.timeoutOrElse({
        duration: "15 minutes",
        orElse: () =>
          Effect.fail(new PreviewFailed({ step: "host", detail: `no answer; see ${layout.logs}` })),
      }),
      Effect.tapError(() => removePreview(name, settings, true).pipe(Effect.ignore)),
    );
    const state: PreviewState = {
      name,
      checkout,
      commit,
      unit: scopeUnit(name),
      tmuxSocket: unitName(name),
      hostname: net.hostname,
      owner: net.owner,
      tailnet: ports,
      loopback: ready.loopback,
      pid: ready.pid,
      localUrl: ready.localUrl,
      apiKeyFile: join(layout.data, "keys.json"),
      createdAt: new Date().toISOString(),
      timings: { ...ready.timings, total: (Date.now() - started) / 1000 },
    };
    yield* fs.writeFileString(layout.state, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    yield* Effect.gen(function* () {
      for (const surface of surfaces)
        yield* serveAdd(ports[surface], `http://127.0.0.1:${ready.loopback[surface]}`);
    }).pipe(Effect.tapError(() => removePreview(name, settings, true).pipe(Effect.ignore)));
    const total = (Date.now() - started) / 1000;
    yield* fs.writeFileString(
      layout.state,
      `${JSON.stringify({ ...state, timings: { ...state.timings, total } }, null, 2)}\n`,
      { mode: 0o600 },
    );
    yield* printLinks(state);
    yield* Console.log(
      `  Ready in ${total.toFixed(1)}s (${Object.entries(ready.timings)
        .map(([step, seconds]) => `${step} ${seconds.toFixed(1)}s`)
        .join(
          ", ",
        )}). Apps: ${ready.apps.join(", ")}. Memory: ${gigabytes(yield* memoryBytes(name))}.`,
    );
  });

export const down = (name: string, flags: SettingFlags) =>
  Effect.gen(function* () {
    const settings = yield* resolveSettings(flags);
    const valid = yield* Schema.decodeUnknownEffect(PreviewName)(name).pipe(
      Effect.mapError(() => new PreviewFailed({ step: "name", detail: `invalid name ${name}` })),
    );
    const removed = yield* removePreview(valid, settings);
    yield* Console.log(
      removed.length === 0
        ? `Nothing to remove for ${valid}.`
        : `Removed ${valid}:\n${removed.map((item) => `  ${item}`).join("\n")}`,
    );
  });

export const list = (flags: SettingFlags) =>
  Effect.gen(function* () {
    const settings = yield* resolveSettings(flags);
    const states = yield* allStates(settings);
    if (states.length === 0) {
      yield* Console.log("No previews.");
      return;
    }
    for (const state of states) {
      const active = yield* scopeActive(state.name);
      yield* Console.log(
        `${state.name}: ${active ? "running" : "stopped"}, ${gigabytes(yield* memoryBytes(state.name))}, since ${state.createdAt}`,
      );
      yield* printLinks(state);
    }
  });

const check = (label: string, ok: boolean, detail: string) =>
  Console.log(`  ${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`).pipe(
    Effect.as(ok),
  );

export const doctor = (name: Option.Option<string>, flags: SettingFlags) =>
  Effect.gen(function* () {
    const settings = yield* resolveSettings(flags);
    const results: Array<boolean> = [];
    yield* Console.log("Host");
    const net = yield* tailnet.pipe(Effect.option);
    results.push(
      yield* check(
        "tailscale",
        Option.isSome(net),
        Option.match(net, {
          onNone: () => "status unavailable",
          onSome: (value) => `${value.hostname}, owner ${value.owner}`,
        }),
      ),
    );
    for (const tool of ["ttyd", "opencode"] as const)
      results.push(yield* check(tool, yield* toolInstalled(tool), toolPath(tool)));
    const access = Option.flatten(
      yield* readModelAccess(settings.modelSettings).pipe(Effect.option),
    );
    if (Option.isNone(access)) {
      results.push(
        yield* check("model access", false, `no base URL and token in ${settings.modelSettings}`),
      );
    } else {
      const probe = yield* probeModelAccess(access.value).pipe(Effect.option);
      results.push(
        yield* check(
          "model access",
          Option.isSome(probe) && probe.value.status === 200,
          Option.match(probe, {
            onNone: () => `${access.value.baseUrl} did not answer`,
            onSome: (value) =>
              `${access.value.baseUrl} answered ${value.status} in ${value.milliseconds} ms`,
          }),
        ),
      );
    }
    const states = (yield* allStates(settings)).filter(
      (state) => Option.isNone(name) || state.name === name.value,
    );
    if (Option.isSome(name) && states.length === 0)
      results.push(yield* check(`preview ${name.value}`, false, "no such preview"));
    const entries = yield* serveEntries.pipe(Effect.orElseSucceed((): Array<ServeEntry> => []));
    for (const state of states) {
      yield* Console.log(`Preview ${state.name}`);
      results.push(yield* check("scope", yield* scopeActive(state.name), state.unit));
      results.push(yield* check("memory", true, gigabytes(yield* memoryBytes(state.name))));
      for (const surface of surfaces) {
        const entry = entries.find((candidate) => candidate.port === state.tailnet[surface]);
        results.push(
          yield* check(
            `serve :${state.tailnet[surface]} (${surface})`,
            entry?.proxy === `http://127.0.0.1:${state.loopback[surface]}` &&
              entry.funnel === false,
            entry === undefined ? "missing" : entry.funnel ? "FUNNEL IS ON" : "",
          ),
        );
      }
      const owner = { "tailscale-user-login": state.owner };
      const stranger = yield* gatewayRequest(state.loopback.home, "/", {
        "tailscale-user-login": "someone-else@example.com",
      }).pipe(Effect.option);
      results.push(
        yield* check(
          "gateway refuses other logins",
          Option.isSome(stranger) && stranger.value.status === 403,
          Option.match(stranger, { onNone: () => "no answer", onSome: (r) => `${r.status}` }),
        ),
      );
      for (const surface of surfaces) {
        const answer = yield* gatewayRequest(state.loopback[surface], "/", owner).pipe(
          Effect.option,
        );
        results.push(
          yield* check(
            `gateway ${surface}`,
            Option.isSome(answer) && answer.value.status < 400,
            Option.match(answer, { onNone: () => "no answer", onSome: (r) => `${r.status}` }),
          ),
        );
      }
      const open = yield* gatewayRequest(state.loopback.home, "/open", owner).pipe(Effect.option);
      results.push(
        yield* check(
          "sign-in link",
          Option.isSome(open) &&
            open.value.status === 302 &&
            open.value.location?.startsWith(`https://${state.hostname}:${state.tailnet.app}/`) ===
              true,
          Option.match(open, { onNone: () => "no answer", onSome: (r) => `${r.status}` }),
        ),
      );
      const tools = yield* readApiKey(state.apiKeyFile).pipe(
        Effect.flatMap((key) => listTools(`${state.localUrl}/mcp`, key)),
        Effect.option,
      );
      results.push(
        yield* check(
          "MCP tools/list",
          Option.isSome(tools) && tools.value.length > 0,
          Option.match(tools, { onNone: () => "no answer", onSome: (t) => t.join(", ") }),
        ),
      );
      const claudePid = yield* run("tmux", [
        "-L",
        state.tmuxSocket,
        "list-panes",
        "-t",
        "claude",
        "-F",
        "#{pane_pid}",
      ]);
      const cgroup = yield* run("cat", [`/proc/${claudePid.stdout.trim()}/cgroup`]);
      results.push(
        yield* check(
          "Claude Code inside the preview scope",
          cgroup.code === 0 && cgroup.stdout.includes(`/${state.unit}`),
          cgroup.stdout.trim(),
        ),
      );
      const panes = yield* run("tmux", [
        "-L",
        state.tmuxSocket,
        "list-panes",
        "-a",
        "-F",
        "#{session_name} #{pane_dead} #{pane_current_command}",
      ]);
      results.push(
        yield* check(
          "Claude Code session",
          panes.code === 0 && panes.stdout.includes("claude 0"),
          panes.stdout.trim(),
        ),
      );
    }
    const failures = results.filter((ok) => !ok).length;
    yield* Console.log(failures === 0 ? "All checks passed." : `${failures} check(s) failed.`);
    if (failures > 0) yield* Effect.sync(() => (process.exitCode = 1));
  });
