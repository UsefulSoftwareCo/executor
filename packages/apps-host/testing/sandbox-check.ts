import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DARWIN_SANDBOX_SWEEP } from "../src/node/page-build-sandbox-sweep.ts";

const DIAGNOSE = String.raw`import { dlopen, FFIType, read } from "bun:ffi";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const [directory, hostPid] = process.argv.slice(2);
const c = (text) => Buffer.from(text + "\0");
const stack = process.arch === "arm64" ? [FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64] : [];
const padding = stack.map(() => 0);
const system = dlopen("/usr/lib/libSystem.B.dylib", {
  sandbox_check: { args: [FFIType.i32, FFIType.ptr, FFIType.i32, ...stack, FFIType.ptr], returns: FFIType.i32 },
  dlopen: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.ptr },
  dlsym: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
  __error: { args: [], returns: FFIType.ptr },
}).symbols;
const handle = system.dlopen(c("/usr/lib/libSystem.B.dylib"), 2);
const noReportAt = system.dlsym(handle, c("SANDBOX_CHECK_NO_REPORT"));
const canonicalAt = system.dlsym(handle, c("SANDBOX_CHECK_CANONICAL"));
const noReport = noReportAt === null ? null : read.i32(noReportAt, 0);
const errno = () => read.i32(system.__error(), 0);
const call = (pid, operation, type, path) => {
  const answer = system.sandbox_check(pid, operation === null ? null : c(operation), type, ...padding, path === null ? null : c(path));
  return answer === 0 ? 0 : answer + " (errno " + errno() + ")";
};
const existing = join(directory, "existing");
mkdirSync(existing, { recursive: true });
const paths = {
  existingDirectory: existing,
  newFileInExistingDirectory: join(existing, "new-file"),
  newFileInMissingDirectory: join(directory, "missing", "new-file"),
  home: process.env.HOME,
};
const describe = (pid) => {
  const out = { sandboxed: call(pid, null, 0, null) };
  for (const [name, path] of Object.entries(paths)) {
    out[name + ":plain"] = call(pid, "file-write-data", 1, path);
    if (noReport !== null) out[name + ":noReport"] = call(pid, "file-write-data", 1 | noReport, path);
  }
  out["read existing:plain"] = call(pid, "file-read-data", 1, existing);
  return out;
};
const ancestors = [];
for (let pid = Number(hostPid); pid > 0 && ancestors.length < 12; ) {
  const row = spawnSync("/bin/ps", ["-o", "ppid=,command=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
  if (row === "") break;
  const [ppid, ...command] = row.split(/\s+/u);
  ancestors.push({ pid, command: command.join(" ").slice(0, 120), ...describe(pid) });
  if (pid === 1) break;
  pid = Number(ppid);
}
const started = (args) => new Promise((resolve) => {
  const child = spawn(args[0], args.slice(1), { stdio: ["ignore", "pipe", "ignore"] });
  child.stdout.on("data", () => { const answer = describe(child.pid); child.kill("SIGKILL"); resolve(answer); });
  setTimeout(() => { child.kill("SIGKILL"); resolve("did not start"); }, 5000);
});
const plainChild = await started(["/bin/sh", "-c", "echo ready; exec /bin/sleep 30"]);
const sandboxedChild = await started(["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny file-write*)(allow file-write* (subpath " + JSON.stringify(existing) + "))", "/bin/sh", "-c", "echo ready; exec /bin/sleep 30"]);
process.stdout.write(JSON.stringify({ noReport, canonical: canonicalAt === null ? null : read.i32(canonicalAt, 0), self: { pid: process.pid, ...describe(process.pid) }, ancestors, plainChild, sandboxedChild }, null, 2) + "\n");
`;

const bun = process.argv[2] ?? "bun";
const directory = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-check-")));
const variants = {
  asShipped: DARWIN_SANDBOX_SWEEP,
  withoutStackPadding: DARWIN_SANDBOX_SWEEP.replace(
    'process.arch === "arm64" ? [FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64] : []',
    "[]",
  ),
};
const answers: Record<string, unknown> = { bun, arch: process.arch };
const diagnose = join(directory, "diagnose.mjs");
writeFileSync(diagnose, DIAGNOSE);
const diagnosed = spawnSync(bun, [diagnose, join(directory, "diagnose"), String(process.pid)], {
  encoding: "utf8",
  timeout: 30_000,
});
answers.diagnose = {
  exit: diagnosed.status,
  stdout: diagnosed.stdout.trim(),
  stderr: diagnosed.stderr.trim(),
};
for (const [name, script] of Object.entries(variants)) {
  const file = join(directory, `${name}.mjs`);
  writeFileSync(file, script);
  const ran = spawnSync(
    bun,
    [
      file,
      "self-test",
      String(process.pid),
      join(directory, "inside"),
      join(directory, "beside"),
      homedir(),
    ],
    { encoding: "utf8", timeout: 20_000 },
  );
  answers[name] = { exit: ran.status, stdout: ran.stdout.trim(), stderr: ran.stderr.trim() };
}
rmSync(directory, { recursive: true, force: true });
process.stdout.write(`${JSON.stringify(answers, null, 2)}\n`);
