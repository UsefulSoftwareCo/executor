export const LINUX_SANDBOX_LAUNCHER = String.raw`import { dlopen, FFIType, ptr } from "bun:ffi";
import { readFileSync } from "node:fs";

const [policyPath, separator, ...command] = process.argv.slice(2);
if (policyPath === "--probe") {
  const probe = dlopen("libc.so.6", { syscall: { args: [FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64], returns: FFIType.i64 } });
  process.stdout.write("landlock " + (Number(probe.symbols.syscall(444n, 0n, 0n, 1n, 0n, 0n))) + "\n");
  process.exit(0);
}
if (policyPath === undefined || separator !== "--" || command.length === 0) {
  process.stderr.write("usage: launcher <policy.json> -- <command...>\n");
  process.exit(64);
}
const policy = JSON.parse(readFileSync(policyPath, "utf8"));
const libc = dlopen("libc.so.6", {
  syscall: { args: [FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64, FFIType.i64], returns: FFIType.i64 },
  open: { args: [FFIType.cstring, FFIType.i32], returns: FFIType.i32 },
  close: { args: [FFIType.i32], returns: FFIType.i32 },
  prctl: { args: [FFIType.i32, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64], returns: FFIType.i32 },
});
const sys = libc.symbols;
const fail = (what) => {
  process.stderr.write("The page build's sandbox could not be set up: " + (what) + ".\n");
  process.exit(70);
};
const CREATE = 444n, ADD = 445n, RESTRICT = 446n;
const abi = Number(sys.syscall(CREATE, 0n, 0n, 1n, 0n, 0n));
if (abi < 4) fail(abi < 0 ? "Landlock is unavailable" : "Landlock ABI " + abi + " is below 4");
const EXECUTE = 1n, WRITE = 2n, READ = 4n, READ_DIR = 8n, REMOVE_DIR = 16n, REMOVE_FILE = 32n,
  MAKE_CHAR = 64n, MAKE_DIR = 128n, MAKE_REG = 256n, MAKE_SOCK = 512n, MAKE_FIFO = 1024n,
  MAKE_BLOCK = 2048n, MAKE_SYM = 4096n, REFER = 8192n, TRUNCATE = 16384n;
const ALL = 0x7fffn;
const READ_ONLY = EXECUTE | READ | READ_DIR;
const READ_WRITE = READ_ONLY | WRITE | REMOVE_DIR | REMOVE_FILE | MAKE_DIR | MAKE_REG | MAKE_SYM | MAKE_FIFO | MAKE_SOCK | REFER | TRUNCATE;
const SCOPE_ABSTRACT_UNIX_SOCKET = 1n, SCOPE_SIGNAL = 2n;
const attr = abi >= 6
  ? new BigUint64Array([ALL, 3n, SCOPE_ABSTRACT_UNIX_SOCKET | SCOPE_SIGNAL])
  : new BigUint64Array([ALL, 3n]);
const ruleset = Number(sys.syscall(CREATE, BigInt(ptr(attr)), BigInt(attr.byteLength), 0n, 0n, 0n));
if (ruleset < 0) fail("landlock_create_ruleset failed");
const pathRule = (path, access) => {
  const fd = sys.open(Buffer.from((path) + "\0"), 0x200000 | 0x80000);
  if (fd < 0) return;
  const rule = new Uint8Array(12);
  const view = new DataView(rule.buffer);
  view.setBigUint64(0, access, true);
  view.setInt32(8, fd, true);
  const added = Number(sys.syscall(ADD, BigInt(ruleset), 1n, BigInt(ptr(rule)), 0n, 0n));
  sys.close(fd);
  if (added < 0) {
    const files = access & ~(READ_DIR | REMOVE_DIR | REMOVE_FILE | MAKE_CHAR | MAKE_DIR | MAKE_REG | MAKE_SOCK | MAKE_FIFO | MAKE_BLOCK | MAKE_SYM | REFER);
    view.setBigUint64(0, files, true);
    const fd2 = sys.open(Buffer.from((path) + "\0"), 0x200000 | 0x80000);
    view.setInt32(8, fd2, true);
    const again = Number(sys.syscall(ADD, BigInt(ruleset), 1n, BigInt(ptr(rule)), 0n, 0n));
    sys.close(fd2);
    if (again < 0) fail("a rule for " + (path) + " was refused");
  }
};
for (const path of policy.read) pathRule(path, READ_ONLY);
if (policy.inline !== undefined) {
  pathRule("/proc/" + (process.pid), READ_ONLY);
  for (const path of policy.procFiles ?? []) pathRule(path, READ_ONLY);
}
for (const path of policy.write) pathRule(path, READ_WRITE);
for (const port of policy.tcpConnect ?? []) {
  const rule = new BigUint64Array([2n, BigInt(port)]);
  if (Number(sys.syscall(ADD, BigInt(ruleset), 2n, BigInt(ptr(rule)), 0n, 0n)) < 0)
    fail("a rule for port " + (port) + " was refused");
}
if (sys.prctl(38, 1n, 0n, 0n, 0n) !== 0) fail("no_new_privs was refused");
{
  const table = {
    x64: { arch: 0xc000003e, socket: 41, refused: [101, 310, 311, 248, 249, 250, 425] },
    arm64: { arch: 0xc00000b7, socket: 198, refused: [117, 270, 271, 217, 218, 219, 425] },
  }[process.arch];
  if (table === undefined) fail("no seccomp filter for " + (process.arch));
  const EPERM = 0x50000 | 1, EACCES = 0x50000 | 13, ALLOW = 0x7fff0000, KILL = 0x80000000;
  const insns = [[0x20, 0, 0, 4], [0x15, 1, 0, table.arch], [0x06, 0, 0, KILL], [0x20, 0, 0, 0], [0x35, 0, 1, 0x40000000], [0x06, 0, 0, KILL]];
  for (const nr of table.refused) insns.push([0x15, 0, 1, nr], [0x06, 0, 0, EPERM]);
  if (policy.sockets === "none") insns.push([0x15, 0, 1, table.socket], [0x06, 0, 0, EACCES]);
  else insns.push([0x15, 0, 5, table.socket], [0x20, 0, 0, 16], [0x15, 1, 0, 2], [0x15, 0, 1, 10], [0x06, 0, 0, ALLOW], [0x06, 0, 0, EACCES]);
  insns.push([0x06, 0, 0, ALLOW]);
  const filter = new Uint8Array(insns.length * 8);
  const fview = new DataView(filter.buffer);
  insns.forEach(([code, jt, jf, k], index) => {
    fview.setUint16(index * 8, code, true);
    fview.setUint8(index * 8 + 2, jt);
    fview.setUint8(index * 8 + 3, jf);
    fview.setUint32(index * 8 + 4, k >>> 0, true);
  });
  const program = new Uint8Array(16);
  const pview = new DataView(program.buffer);
  pview.setUint16(0, insns.length, true);
  pview.setBigUint64(8, BigInt(ptr(filter)), true);
  if (sys.prctl(22, 2n, BigInt(ptr(program)), 0n, 0n) !== 0) fail("the seccomp filter was refused");
}
if (Number(sys.syscall(RESTRICT, BigInt(ruleset), 0n, 0n, 0n, 0n)) < 0) fail("landlock_restrict_self failed");
sys.close(ruleset);
for (const name of Object.keys(process.env)) delete process.env[name];
Object.assign(process.env, policy.env);
if (policy.inline !== undefined) {
  process.chdir(policy.inline.cwd);
  process.argv = [process.argv[0], ...command];
  await import(command[0]);
} else {
  const child = Bun.spawn(command, { stdio: ["ignore", "inherit", "inherit"], env: policy.env, cwd: policy.cwd });
  process.exit(await child.exited);
}
`;
