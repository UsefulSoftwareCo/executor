import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdtempSync, readFileSync, statSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { offlineEnvironment } from "../../../../lab/src/contracts/offline.ts";

const cli = join(import.meta.dirname, "../src/bin.ts");
const table = () =>
  execFileSync("/bin/ps", ["-axww", "-o", "pid=,ppid=,stat=,lstart=,comm="], {
    encoding: "utf8",
    env: { LC_ALL: "C", TZ: "UTC0" },
  })
    .split("\n")
    .flatMap((line) => {
      const row = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.{24})\s+(.+)$/u.exec(line);
      return !row || row[3]?.startsWith("Z")
        ? []
        : [{ pid: Number(row[1]), parent: Number(row[2]), started: row[4], command: row[5] ?? "" }];
    });
const until = async (ready: () => boolean, message: string, ms = 90_000) => {
  const end = performance.now() + ms;
  while (!ready()) {
    if (performance.now() > end) throw new Error(message);
    await pause(25);
  }
};

type ProcessRow = ReturnType<typeof table>[number];
const sameProcess = (left: ProcessRow, right: ProcessRow) =>
  left.pid === right.pid && left.started === right.started && left.command === right.command;

const orphan = async (root: string, name: string, directory?: string) => {
  const program = join(root, name);
  copyFileSync("/bin/sleep", program);
  const pid = Number(
    execFileSync(
      "/bin/sh",
      [
        "-c",
        directory === undefined
          ? '"$1" 300 </dev/null >/dev/null 2>&1 & echo $!'
          : '"$1" 300 3<"$2" </dev/null >/dev/null 2>&1 & echo $!',
        "orphan",
        program,
        directory ?? "",
      ],
      { cwd: root, encoding: "utf8" },
    ),
  );
  let found: ProcessRow | undefined;
  await until(() => {
    const rows = table();
    found = rows.find((row) => row.pid === pid && basename(row.command) === name);
    return (
      found !== undefined &&
      (found.parent === 1 ||
        rows.some((row) => row.pid === found?.parent && basename(row.command) === "systemd"))
    );
  }, `did not find orphaned ${name}`);
  if (!found) throw new Error("orphan exited");
  return found;
};

const checkDirectory = (pid: number, directory: string) => {
  if (process.platform === "linux") {
    const descriptor = statSync(`/proc/${pid}/fd/3`, { bigint: true });
    const storage = statSync(directory, { bigint: true });
    if (descriptor.dev !== storage.dev || descriptor.ino !== storage.ino)
      throw new Error("directory not open");
  } else {
    const open = execFileSync(
      "/usr/sbin/lsof",
      ["-nP", "-a", "-p", String(pid), "-d", "3", "-Fp", "--", directory],
      { encoding: "utf8" },
    );
    if (!open.split("\n").includes(`p${pid}`)) throw new Error("directory not open");
  }
};

const reusePid = (directory: string, dead: number | undefined, replacement: ProcessRow) => {
  const file = join(directory, ".server.lock", "owner.json");
  const owner = JSON.parse(readFileSync(file, "utf8"));
  const started =
    process.platform === "linux"
      ? readFileSync(`/proc/${replacement.pid}/stat`, "utf8").split(") ")[1]?.split(" ")[19]
      : replacement.started;
  if (owner.pid !== dead || !owner.boot || !owner.started || !started || owner.started === started)
    throw new Error("expected different process start times on the same boot");
  writeFileSync(file, JSON.stringify({ ...owner, pid: replacement.pid }));
};

type Phase =
  | "collector"
  | "idle"
  | "busy"
  | "starting"
  | "takeover"
  | "isolation"
  | "strangers"
  | "reused-pid";
export const exercise = async (phase: Phase, telemetry: boolean) => {
  const root = mkdtempSync(join(tmpdir(), "helper lifetime "));
  const servers: ChildProcess[] = [];
  const helpers: ProcessRow[] = [];
  const strangers: ProcessRow[] = [];
  const reuse = phase === "strangers" || phase === "reused-pid";
  const environment = (name: string) => ({
    ...offlineEnvironment,
    PATH: process.env.PATH,
    HOME: root,
    ...(phase === "isolation" ? { LAB_HELPER_PIDS: helpers.map(({ pid }) => pid).join(",") } : {}),
    ...(reuse ? { LAB_STRANGER_PIDS: strangers.map(({ pid }) => pid).join(",") } : {}),
    EXECUTOR_PORT: "0",
    EXECUTOR_KEY_STORAGE: "file",
    EXECUTOR_DATA_DIR: join(root, name),
    ...(telemetry ? {} : { OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1" }),
  });
  const start = async (name: string, old = false, starting = false) => {
    const env = environment(name);
    const fixture = phase === "collector";
    if (fixture)
      writeFileSync(
        join(root, "executor-collector"),
        `#!/bin/sh
echo '{"event":"listening","port":42000}'
exec /bin/sleep 120
`,
        { mode: 0o755 },
      );
    const child = spawn(
      process.execPath,
      fixture
        ? [join(import.meta.dirname, "collector-parent.ts"), root]
        : old
          ? [join(import.meta.dirname, "previous-server.ts")]
          : [
              ...(starting
                ? ["--import", new URL("./pause-at-workerd.ts", import.meta.url).href]
                : []),
              cli,
              "serve",
            ],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );
    servers.push(child);
    let refused = false;
    child.stderr.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("Another Executor is using the data directory")) refused = true;
    });
    let ready = false;
    let listening = false;
    child.stdout.on("data", (chunk: Buffer) => {
      if (chunk.toString().includes("workerd listening")) listening = true;
      if (chunk.toString().includes(old || fixture ? "ready" : "Executor: http")) ready = true;
    });
    let found: ReturnType<typeof table> = [];
    await until(() => {
      if (reuse && !old) assert.equal(refused, false, "a reused PID must not block takeover");
      if (child.exitCode !== null || child.signalCode !== null)
        throw new Error("server exited during startup");
      if (starting ? !listening : !ready) return false;
      found = table().filter(
        (row) =>
          row.parent === child.pid &&
          (fixture
            ? row.command.endsWith("sleep")
            : /(?:^|\/)(workerd|executor-collec(?:tor)?)$/u.test(row.command)),
      );
      return fixture
        ? found.length === 1
        : found.some((row) => row.command.endsWith("workerd")) &&
            (!telemetry || found.some((row) => row.command.includes("executor-collec")));
    }, "helpers did not start");
    helpers.push(...found);
    if (starting && ready) throw new Error("missed startup");
    const alive = () => table().filter((row) => found.some((helper) => sameProcess(helper, row)));
    return { child, env, alive, count: found.length };
  };
  const app = createServer();
  let call: ChildProcess | undefined;
  try {
    const recovering = phase === "takeover" || phase === "isolation";
    const other = recovering ? await start("other", phase === "isolation") : undefined;
    if (other && phase === "isolation") {
      const exited = once(other.child, "exit");
      other.child.kill("SIGKILL");
      await exited;
      if (other.alive().length !== other.count) throw new Error("other server left no helpers");
    }
    const server = await start("server", recovering || reuse, phase === "starting");
    const run = (...args: string[]) =>
      execFileSync(process.execPath, [cli, ...args], {
        env: server.env,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    if (phase === "busy") {
      app.listen(0, "127.0.0.1");
      await once(app, "listening");
      const address = app.address();
      if (!address || typeof address === "string") throw new Error("no listener");
      const files = mkdtempSync(join(root, "app"));
      const { version } = JSON.parse(run("apps", "framework"));
      writeFileSync(
        join(files, "package.json"),
        JSON.stringify({ name: "hold", private: true, dependencies: { apps: version } }),
      );
      writeFileSync(
        join(files, "index.ts"),
        `import { defineApp, object, query, router } from "apps";
export default defineApp({}, async () => ({ tools: router({
  wait: query({ description: "Wait", input: object({}) }, async () =>
    (await fetch("http://127.0.0.1:${address.port}/")).text())
}) }));`,
      );
      const { id } = JSON.parse(run("apps", "create", "--name", "Hold", "--files", files));
      run("apps", "deploy", "--app", id, "--files", files);
      let invoked = false;
      app.once("request", () => {
        invoked = true;
      });
      call = spawn(
        process.execPath,
        [cli, "execute", "--code", "return await tools.hold.wait({})"],
        { env: server.env, stdio: "ignore" },
      );
      await until(() => invoked || call?.exitCode !== null, "app did not call back");
      if (!invoked) throw new Error("app exited before calling back");
    }
    const killed = performance.now();
    const exited = once(server.child, "exit");
    server.child.kill("SIGKILL");
    await exited;
    if (reuse) {
      const directory = server.env.EXECUTOR_DATA_DIR;
      if (phase === "strangers") {
        strangers.push(await orphan(root, "workerd"));
        const storage = join(directory, "workerd", "executor-app-data");
        const holder = await orphan(root, "observer", storage);
        strangers.push(holder);
        checkDirectory(holder.pid, storage);
      }
      const replacement = await orphan(root, "replacement");
      strangers.push(replacement);
      reusePid(directory, server.child.pid, replacement);
    }
    if (other || reuse) {
      if (server.alive().length !== server.count) throw new Error("old server left no helpers");
      await start("server");
    }
    while (server.alive().length && performance.now() - killed < 5000) await pause(25);
    return {
      remaining: server.alive().length,
      isolated:
        (!other || other.alive().length === other.count) &&
        strangers.every((before) => table().some((after) => sameProcess(before, after))),
    };
  } finally {
    call?.kill();
    app.closeAllConnections();
    app.close();
    for (const server of servers) {
      if (server.exitCode !== null || server.signalCode !== null) continue;
      const exited = once(server, "exit");
      server.kill(phase === "starting" ? "SIGKILL" : "SIGTERM");
      await exited;
    }
    for (const helper of [...helpers, ...strangers]) {
      if (table().some((row) => sameProcess(helper, row))) process.kill(helper.pid, "SIGKILL");
    }
    rmSync(root, { recursive: true, force: true });
  }
};

if (import.meta.main) {
  for (const phase of ["idle", "busy", "starting", "takeover", "isolation", "strangers"] as const) {
    const result = await exercise(phase, true);
    console.log(phase, result);
    if (result.remaining || !result.isolated) throw new Error(`Failed ${phase}`);
  }
}
