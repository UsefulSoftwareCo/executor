import { spawn, spawnSync } from "node:child_process";
import dgram from "node:dgram";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type NetworkMode = "isolated" | "present";

export interface Attempt {
  readonly via: "dns" | "tcp";
  readonly target: string;
  readonly process: string;
  readonly pid: number | null;
  readonly ancestry: ReadonlyArray<string>;
}

export interface NetworkRecord {
  readonly mode: NetworkMode;
  readonly how: string;
  readonly attempts: ReadonlyArray<Attempt>;
}

export const networkFile = "network.json";

export const enclosingRecordVariable = "LAB_NETWORK_RECORD";

const self = fileURLToPath(import.meta.url);
const dockerRange = { base: 0xac100000, mask: 0xfff00000 };

const truthy = (value: string | undefined) =>
  value !== undefined && value !== "" && value !== "0" && value !== "false";

const read = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

const v4 = (hex: string) => {
  const word = Number.parseInt(hex, 16);
  return [word & 255, (word >>> 8) & 255, (word >>> 16) & 255, word >>> 24];
};
const v4Number = (octets: ReadonlyArray<number>) =>
  ((octets[0]! << 24) | (octets[1]! << 16) | (octets[2]! << 8) | octets[3]!) >>> 0;
const privateV4 = (value: number) =>
  value >>> 24 === 10 ||
  value >>> 24 === 127 ||
  (value & 0xfff00000) >>> 0 === 0xac100000 ||
  (value & 0xffff0000) >>> 0 === 0xc0a80000 ||
  (value & 0xffff0000) >>> 0 === 0xa9fe0000;

const outwardRoutes = () => {
  const outward: Array<string> = [];
  for (const line of read("/proc/net/route").split("\n").slice(1)) {
    const [iface, destination, , , , , , mask] = line.trim().split(/\s+/u);
    if (iface === undefined || destination === undefined || mask === undefined || iface === "lo")
      continue;
    const value = v4Number(v4(destination));
    const bits = v4Number(v4(mask));
    if (bits === 0 || !privateV4(value)) outward.push(`${v4(destination).join(".")} on ${iface}`);
  }
  for (const line of read("/proc/net/ipv6_route").split("\n")) {
    const fields = line.trim().split(/\s+/u);
    const destination = fields[0];
    const iface = fields[9];
    if (destination === undefined || iface === undefined || iface === "lo") continue;
    const prefix = Number.parseInt(fields[1] ?? "0", 16);
    const head = Number.parseInt(destination.slice(0, 4), 16);
    const local = (head & 0xffc0) === 0xfe80 || (head & 0xfe00) === 0xfc00 || head >>> 8 === 0xff;
    if (prefix === 0 || !local) outward.push(`${destination}/${prefix} on ${iface}`);
  }
  return outward;
};

const hasDockerRoute = () =>
  read("/proc/net/route")
    .split("\n")
    .slice(1)
    .some((line) => {
      const [iface, destination, , , , , , mask] = line.trim().split(/\s+/u);
      return (
        iface !== undefined &&
        iface !== "lo" &&
        destination !== undefined &&
        mask !== undefined &&
        v4Number(v4(destination)) === dockerRange.base &&
        v4Number(v4(mask)) === dockerRange.mask
      );
    });

const sinkRoute = () =>
  read("/proc/net/route")
    .split("\n")
    .slice(1)
    .some((line) => {
      const [iface, destination, , , , , , mask] = line.trim().split(/\s+/u);
      return iface === "lo" && destination === "00000000" && mask === "00000000";
    });

const canUnshare = () =>
  process.platform === "linux" &&
  spawnSync("unshare", ["--user", "--map-root-user", "--net", "--mount", "true"], {
    stdio: "ignore",
  }).status === 0 &&
  spawnSync("ip", ["-V"], { stdio: "ignore" }).status === 0;

const inCi = () => truthy(process.env.CI) || truthy(process.env.GITHUB_ACTIONS);

const unshareScript = [
  "set -e",
  "ip link set lo up",
  "ip route add default dev lo",
  "ip -6 route add default dev lo",
  "echo 0 > /proc/sys/net/ipv4/ip_unprivileged_port_start",
  'mount --bind "$3" /etc/resolv.conf',
  "uid=$1 gid=$2",
  "shift 3",
  'exec unshare --user --map-user="$uid" --map-group="$gid" -- "$@"',
].join("\n");

const procNet = (protocol: "tcp" | "tcp6" | "udp" | "udp6") =>
  read(`/proc/net/${protocol}`)
    .split("\n")
    .slice(1)
    .flatMap((line) => {
      const fields = line.trim().split(/\s+/u);
      const [localHex, remoteHex, state, , , , , , inode] = fields.slice(1);
      if (localHex === undefined || remoteHex === undefined || inode === undefined) return [];
      return [{ protocol, localHex, remoteHex, state: state ?? "", inode }];
    });

const address = (hex: string) => {
  const [host, port] = hex.split(":");
  if (host === undefined || port === undefined) return undefined;
  const portNumber = Number.parseInt(port, 16);
  if (host.length === 8) return { family: 4 as const, octets: v4(host), port: portNumber };
  const words = Array.from({ length: 4 }, (_, index) => host.slice(index * 8, index * 8 + 8));
  const bytes = words.flatMap((word) => v4(word));
  return { family: 6 as const, bytes, port: portNumber };
};

const describeAddress = (parsed: NonNullable<ReturnType<typeof address>>) => {
  if (parsed.family === 4) return `${parsed.octets.join(".")}:${parsed.port}`;
  const mapped =
    parsed.bytes.slice(0, 10).every((byte) => byte === 0) &&
    parsed.bytes[10] === 255 &&
    parsed.bytes[11] === 255;
  if (mapped) return `${parsed.bytes.slice(12).join(".")}:${parsed.port}`;
  const groups = Array.from({ length: 8 }, (_, index) =>
    ((parsed.bytes[index * 2]! << 8) | parsed.bytes[index * 2 + 1]!).toString(16),
  );
  return `[${groups.join(":")}]:${parsed.port}`;
};

const allowedRemote = (parsed: NonNullable<ReturnType<typeof address>>, docker: boolean) => {
  const octets =
    parsed.family === 4
      ? parsed.octets
      : parsed.bytes.slice(0, 10).every((byte) => byte === 0) &&
          parsed.bytes[10] === 255 &&
          parsed.bytes[11] === 255
        ? parsed.bytes.slice(12)
        : undefined;
  if (octets === undefined) {
    const zero = parsed.bytes.every((byte) => byte === 0);
    const loopback =
      parsed.bytes.slice(0, 15).every((byte) => byte === 0) && parsed.bytes[15] === 1;
    return zero || loopback;
  }
  const value = v4Number(octets);
  if (value === 0 || octets[0] === 127) return true;
  return docker && (value & dockerRange.mask) >>> 0 === dockerRange.base;
};

const ownerOf = (inode: string) => {
  const wanted = `socket:[${inode}]`;
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/u.test(entry)) continue;
    let descriptors: Array<string>;
    try {
      descriptors = readdirSync(`/proc/${entry}/fd`);
    } catch {
      continue;
    }
    for (const descriptor of descriptors) {
      try {
        if (readlinkSync(`/proc/${entry}/fd/${descriptor}`) === wanted) return Number(entry);
      } catch {}
    }
  }
  return null;
};

const commandLine = (pid: number) =>
  read(`/proc/${pid}/cmdline`).split("\0").filter(Boolean).join(" ").slice(0, 240) ||
  `(pid ${pid} exited)`;

const parentOf = (pid: number) => {
  const status = read(`/proc/${pid}/status`);
  const match = /^PPid:\s+(\d+)/mu.exec(status);
  return match === null ? 0 : Number(match[1]);
};

const ancestry = (pid: number, stop: number) => {
  const chain: Array<string> = [];
  let current = parentOf(pid);
  while (current > 1 && current !== stop && chain.length < 8) {
    chain.push(`${current} ${commandLine(current).slice(0, 120)}`);
    current = parentOf(current);
  }
  return chain;
};

const dnsName = (message: Buffer) => {
  const labels: Array<string> = [];
  let offset = 12;
  while (offset < message.length) {
    const length = message[offset]!;
    if (length === 0) return { name: labels.join("."), end: offset + 5 };
    labels.push(message.subarray(offset + 1, offset + 1 + length).toString("latin1"));
    offset += length + 1;
  }
  return undefined;
};

const refused = (message: Buffer, end: number) => {
  const reply = Buffer.from(message.subarray(0, end));
  reply[2] = 0x80 | (message[2]! & 0x79);
  reply[3] = 0x05;
  reply.writeUInt16BE(1, 4);
  reply.writeUInt16BE(0, 6);
  reply.writeUInt16BE(0, 8);
  reply.writeUInt16BE(0, 10);
  return reply;
};

const watch = (root: () => number) => {
  const attempts: Array<Attempt> = [];
  const seen = new Set<string>();
  const docker = hasDockerRoute();
  const record = (via: Attempt["via"], target: string, inode: string | undefined) => {
    const pid = inode === undefined ? null : ownerOf(inode);
    const key = `${via} ${target} ${pid ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    attempts.push({
      via,
      target,
      pid,
      process: pid === null ? "(no process held the socket)" : commandLine(pid),
      ancestry: pid === null ? [] : ancestry(pid, root()),
    });
  };
  const sockets = new Set<string>();
  const poll = () => {
    for (const protocol of ["tcp", "tcp6"] as const)
      for (const socket of procNet(protocol)) {
        if (socket.state === "0A") continue;
        const remote = address(socket.remoteHex);
        if (remote === undefined || allowedRemote(remote, docker)) continue;
        const key = `${protocol} ${socket.localHex} ${socket.remoteHex} ${socket.inode}`;
        if (sockets.has(key)) continue;
        sockets.add(key);
        record("tcp", describeAddress(remote), socket.inode);
      }
  };
  const timer = setInterval(poll, 25);
  const listeners = (["udp4", "udp6"] as const).map((type) => {
    const socket = dgram.createSocket({ type, ipv6Only: type === "udp6" });
    socket.on("message", (message, peer) => {
      const question = dnsName(message);
      if (question === undefined) return;
      const local = procNet(type === "udp4" ? "udp" : "udp6").find(
        (entry) => address(entry.localHex)?.port === peer.port,
      );
      record("dns", question.name, local?.inode);
      socket.send(refused(message, question.end), peer.port, peer.address);
    });
    return socket;
  });
  const listening = Promise.all(
    listeners.map(
      (socket, index) =>
        new Promise<void>((done, fail) => {
          socket.once("error", fail);
          socket.bind({ port: 53, address: index === 0 ? "0.0.0.0" : "::" }, () => done());
        }),
    ),
  );
  return {
    listening,
    stop: () => {
      poll();
      clearInterval(timer);
      for (const socket of listeners) socket.close();
      return attempts;
    },
  };
};

const banner = (lines: ReadonlyArray<string>) => {
  const width = Math.max(...lines.map((line) => line.length));
  const rule = "!".repeat(width + 4);
  process.stderr.write(
    `${rule}\n${lines.map((line) => `! ${line.padEnd(width)} !`).join("\n")}\n${rule}\n`,
  );
};

const writeRecord = (results: string, record: NetworkRecord) => {
  mkdirSync(results, { recursive: true });
  writeFileSync(join(results, networkFile), `${JSON.stringify(record, null, 2)}\n`);
};

const report = (suite: string, attempts: ReadonlyArray<Attempt>) => {
  for (const attempt of attempts) {
    process.stderr.write(
      `no network: ${suite}: ${attempt.pid === null ? "a process" : `process ${attempt.pid}`} tried to reach ${attempt.via === "dns" ? `the name ${attempt.target}` : `${attempt.target} over ${attempt.via}`}: ${attempt.process}\n`,
    );
    for (const parent of attempt.ancestry)
      process.stderr.write(`no network:     started by ${parent}\n`);
  }
  if (attempts.length > 0)
    process.stderr.write(
      `no network: ${suite} fails: ${attempts.length} attempt${attempts.length === 1 ? "" : "s"} to reach outside loopback. Turn the default off in lab/src/contracts/offline.ts or give the process a loopback stand-in.\n`,
    );
};

const inside = async (options: {
  readonly suite: string;
  readonly results: string;
  readonly how: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
}) => {
  let childPid = 0;
  const watcher = watch(() => childPid);
  try {
    await watcher.listening;
  } catch (error) {
    process.stderr.write(
      `no network: ${options.suite}: cannot listen for name lookups on port 53 in this namespace (${String(error)}). Build the namespace with scripts/no-network/netns.sh.\n`,
    );
    return 2;
  }
  if (!sinkRoute())
    process.stderr.write(
      `no network: ${options.suite}: this namespace has no default route into loopback, so a connection to an outside address fails at once and may not be seen; build it with scripts/no-network/netns.sh.\n`,
    );
  const child = spawn(options.command, options.args, {
    cwd: options.cwd,
    stdio: "inherit",
    env: {
      ...options.env,
      LAB_NETWORK: "isolated",
      GIT_NO_LAZY_FETCH: "1",
      npm_config_offline: "true",
      npm_config_update_notifier: "false",
      [enclosingRecordVariable]: join(options.results, networkFile),
    },
  });
  childPid = child.pid ?? 0;
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  process.on("SIGINT", forward);
  process.on("SIGTERM", forward);
  const status = await new Promise<number>((done) =>
    child.on("exit", (code, signal) =>
      done(code ?? (signal === null ? 1 : 128 + (constants.signals[signal] ?? 0))),
    ),
  );
  process.off("SIGINT", forward);
  process.off("SIGTERM", forward);
  const attempts = watcher.stop();
  writeRecord(options.results, { mode: "isolated", how: options.how, attempts });
  report(options.suite, attempts);
  process.stderr.write(
    `no network: ${options.suite} ran with loopback only (${options.how}); ${attempts.length === 0 ? "nothing tried to reach further" : `${attempts.length} attempts to reach further`}. Record: ${join(options.results, networkFile)}\n`,
  );
  return status !== 0 ? status : attempts.length > 0 ? 1 : 0;
};

export const runWithoutNetwork = async (options: {
  readonly suite: string;
  readonly results: string;
  readonly containers: boolean;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: NodeJS.ProcessEnv;
  readonly cwd: string;
}): Promise<number> => {
  const results = resolve(options.cwd, options.results);
  const outward = outwardRoutes();
  const enclosing = process.env[enclosingRecordVariable];
  if (enclosing !== undefined && enclosing !== "" && outward.length === 0) {
    process.stderr.write(
      `no network: ${options.suite} runs under the watcher that records ${enclosing}; one watcher serves a namespace, so this run records nothing of its own.\n`,
    );
    const child = spawnSync(options.command, options.args, {
      cwd: options.cwd,
      stdio: "inherit",
      env: { ...options.env, LAB_NETWORK: "isolated" },
    });
    return child.status ?? 1;
  }
  if (outward.length === 0 && (!options.containers || hasDockerRoute()))
    return inside({ ...options, results, how: "this process's namespace has no outside route" });
  const allowNetwork = truthy(process.env.LAB_ALLOW_NETWORK);
  const why = allowNetwork
    ? "LAB_ALLOW_NETWORK is set"
    : outward.length === 0
      ? "the namespace has no route to Docker's range, which this suite's containers need"
      : options.containers
        ? "this suite starts containers, which an unprivileged namespace cannot reach"
        : "this machine does not allow an unprivileged network namespace";
  if (!allowNetwork && !options.containers && outward.length > 0 && canUnshare()) {
    const scratch = mkdtempSync(join(tmpdir(), "executor-no-network-"));
    const resolver = join(scratch, "resolv.conf");
    writeFileSync(resolver, "nameserver 127.0.0.1\n");
    try {
      const entered = spawnSync(
        "unshare",
        [
          "--user",
          "--map-root-user",
          "--net",
          "--mount",
          "--",
          "/bin/sh",
          "-c",
          unshareScript,
          "no-network",
          String(process.getuid?.() ?? 0),
          String(process.getgid?.() ?? 0),
          resolver,
          process.execPath,
          self,
          "--inside",
          options.suite,
          results,
          "--",
          options.command,
          ...options.args,
        ],
        { cwd: options.cwd, stdio: "inherit", env: options.env },
      );
      return entered.status ?? 1;
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  if (inCi()) {
    process.stderr.write(
      `no network: ${options.suite} is refused: it would run with a network (${why}), and a CI verdict must come from a loopback-only namespace. Build one with \`sudo scripts/no-network/netns.sh up\` and run the suite through \`sudo -E env "PATH=$PATH" scripts/no-network/netns.sh exec -- <command>\`.\n`,
    );
    return 2;
  }
  const lines = [
    `${options.suite} is running WITH a network: ${why}.`,
    "This verdict may depend on the network; it is not a no-network verdict.",
    "Get one with `bun run remote -- <command>`.",
  ];
  banner(lines);
  const child = spawnSync(options.command, options.args, {
    cwd: options.cwd,
    stdio: "inherit",
    env: { ...options.env, LAB_NETWORK: "present" },
  });
  writeRecord(results, { mode: "present", how: why, attempts: [] });
  banner(lines);
  return child.status ?? 1;
};

if (process.argv[1] === self) {
  const argv = process.argv.slice(2);
  const separator = argv.indexOf("--");
  const [command, ...args] = separator < 0 ? [] : argv.slice(separator + 1);
  const flags = separator < 0 ? argv : argv.slice(0, separator);
  if (command === undefined) {
    process.stderr.write(
      "Usage: node scripts/no-network.ts [--containers] --suite NAME --results DIR -- COMMAND...\n",
    );
    process.exit(2);
  }
  if (flags[0] === "--inside") {
    const [, suite, results] = flags;
    process.exit(
      await inside({
        suite: suite ?? "suite",
        results: results ?? ".lab/results",
        how: "an unprivileged user and network namespace",
        command,
        args,
        env: process.env,
        cwd: process.cwd(),
      }),
    );
  }
  const value = (name: string) => {
    const index = flags.indexOf(name);
    return index < 0 ? undefined : flags[index + 1];
  };
  process.exit(
    await runWithoutNetwork({
      suite: value("--suite") ?? command,
      results: value("--results") ?? ".lab/results",
      containers: flags.includes("--containers"),
      command,
      args,
      env: process.env,
      cwd: process.cwd(),
    }),
  );
}
