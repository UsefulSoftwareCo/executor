export const DARWIN_SANDBOX_SWEEP = String.raw`import { dlopen, FFIType, read } from "bun:ffi";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";

const answer = (value) => {
  process.stdout.write(JSON.stringify(value) + "\n");
  process.exit(0);
};
const refuse = (reason) => answer({ ok: false, reason });
if (process.platform !== "darwin") refuse("not macOS");
const c = (text) => Buffer.from(text + "\0");
const stack = process.arch === "arm64" ? [FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64] : [];
const padding = stack.map(() => 0);
const system = dlopen("/usr/lib/libSystem.B.dylib", {
  sandbox_check: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, ...stack, FFIType.ptr], returns: FFIType.i32 },
  snprintf: { args: [FFIType.ptr, FFIType.u64, FFIType.ptr, ...stack, FFIType.ptr], returns: FFIType.i32 },
  dlopen: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.ptr },
  dlsym: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
}).symbols;

const variadic = () => {
  const expected = "executor-variadic-" + randomUUID();
  const into = new Uint8Array(128);
  const written = system.snprintf(into, into.length, c("%s"), ...padding, c(expected));
  return written === expected.length && Buffer.from(into).toString("utf8", 0, written) === expected;
};
if (!variadic()) refuse("a variadic argument does not arrive where the callee reads it");
const handle = system.dlopen(c("/usr/lib/libSystem.B.dylib"), 2);
const noReportAt = handle === null ? null : system.dlsym(handle, c("SANDBOX_CHECK_NO_REPORT"));
if (noReportAt === null) refuse("SANDBOX_CHECK_NO_REPORT is not exported");
const FILTER_PATH = 1;
const flags = FILTER_PATH | read.i32(noReportAt, 0);
const operation = c("file-write-data");
const writable = (pid, path) => system.sandbox_check(pid, operation, flags, ...padding, c(path));
const sandboxed = (pid) => system.sandbox_check(pid, null, 0, ...padding, null);

const [mode, ...rest] = process.argv.slice(2);
if (mode === "self-test") {
  const [hostPid, inside, beside, home] = rest;
  mkdirSync(inside, { recursive: true });
  mkdirSync(beside, { recursive: true });
  process.on("exit", () => { rmSync(inside, { recursive: true, force: true }); rmSync(beside, { recursive: true, force: true }); });
  if (sandboxed(Number(hostPid)) !== 0) refuse("the host is itself inside a sandbox (sandbox_check answered " + sandboxed(Number(hostPid)) + "), so a build's processes cannot be told from it");
  const host = [writable(Number(hostPid), inside), writable(Number(hostPid), beside)];
  if (host[0] !== 0 || host[1] !== 0) refuse("the unsandboxed host answered " + host.join(" and ") + ", not 0 and 0");
  const profile = "(version 1)(allow default)(deny file-write*)(allow file-write* (subpath " + JSON.stringify(inside) + "))";
  const child = spawn("/usr/bin/sandbox-exec", ["-p", profile, "/bin/sh", "-c", "echo ready; exec /bin/sleep 30"], { stdio: ["ignore", "pipe", "ignore"] });
  const ready = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 5000);
    child.stdout.on("data", (chunk) => { if (String(chunk).includes("ready")) { clearTimeout(timer); resolve(true); } });
    child.on("exit", () => { clearTimeout(timer); resolve(false); });
  });
  const answers = ready ? [writable(child.pid, inside), writable(child.pid, beside), writable(child.pid, home)] : [];
  child.kill("SIGKILL");
  if (!ready) refuse("the known sandbox-exec child did not start");
  if (answers[0] !== 0 || answers[1] !== 1 || answers[2] !== 1)
    refuse("the known sandbox-exec child answered " + answers.join(", ") + ", not 0, 1 and 1");
  answer({ ok: true });
}
if (mode !== "sweep" && mode !== "list") refuse("usage: sweep|list <host pid> <root> <inside> <home> | self-test <host pid> <inside> <beside> <home>");

const [hostPid, root, inside, home] = rest;
const uid = process.getuid();
const listed = () => {
  const ps = spawnSync("/bin/ps", ["-axo", "pid=,ppid=,uid=,rss=,stat="], { encoding: "utf8" });
  if (ps.status !== 0) return undefined;
  return ps.stdout.split("\n").map((line) => line.trim().split(/\s+/u)).filter((row) => row.length === 5)
    .map(([pid, ppid, owner, rss, stat]) => ({ pid: Number(pid), ppid: Number(ppid), uid: Number(owner), rss: Number(rss) * 1024, stat }));
};
const spared = (rows) => {
  const parents = new Map(rows.map((row) => [row.pid, row.ppid]));
  const kept = new Set([process.pid]);
  for (let pid = Number(hostPid); pid > 1 && !kept.has(pid); pid = parents.get(pid) ?? 1) kept.add(pid);
  return kept;
};
const matching = () => {
  const rows = listed();
  if (rows === undefined) return undefined;
  const kept = spared(rows);
  return rows.filter((row) => row.uid === uid && !kept.has(row.pid) && !row.stat.startsWith("Z"))
    .filter((row) => writable(row.pid, inside) === 0 && writable(row.pid, root) === 1 && writable(row.pid, home) === 1);
};
if (mode === "list") {
  const found = matching();
  if (found === undefined) refuse("the process list could not be read");
  answer({ ok: true, processes: found.map((row) => ({ pid: row.pid, rss: row.rss })) });
}
const deadline = Date.now() + 5000;
const killed = [];
for (;;) {
  const found = matching()?.map((row) => row.pid);
  if (found === undefined) refuse("the process list could not be read");
  if (found.length === 0) answer({ ok: true, killed: [...new Set(killed)], left: [] });
  if (Date.now() > deadline) answer({ ok: true, killed: [...new Set(killed)], left: found });
  for (const pid of found) {
    try { process.kill(pid, "SIGKILL"); killed.push(pid); } catch {}
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
}
`;
