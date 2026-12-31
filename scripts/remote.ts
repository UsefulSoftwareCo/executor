import { spawn, spawnSync, type SpawnSyncOptions } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  lstatSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkoutName,
  deletionOf,
  sweepOf,
  type RemoteMachine,
} from "../ci/src/implementation/remote-machines.ts";
import {
  dollarsLeft,
  runsHere,
  staysInside,
  stopReason,
  type Reading,
} from "../ci/src/implementation/remote-budget.ts";
import {
  atStart,
  keepsOwnFolder,
  isWork,
  lookAt,
  mayClear,
  standingAfter,
  startedAt,
  takeOverMs,
  workRoot,
  workRoots,
  type Standing,
  type Started,
} from "../ci/src/implementation/remote-starter.ts";

const api = "https://boat.dev/api/v1";
const baseSnapshot = "executor-next-base";
const prefix = "xn-";
const label = "executor-next";
const rates: Record<string, number> = { small: 0.018, default: 0.036, large: 0.072, xlarge: 0.2 };
const idleSeconds = 600;
const heartbeatMs = 120_000;
const minimumDollars = Number(process.env.REMOTE_MINIMUM_DOLLARS ?? 30);
const notRunStatus = 75;
const dollarsPerStart = 0.07;
const saveMs = 120_000;
const machineOut = "/tmp/xn/out";
const vmScript = fileURLToPath(new URL("./remote/vm.sh", import.meta.url));

const allowed: ReadonlyArray<{ path: string; blob: string; why: string }> = [
  {
    path: "packages/apps-next/test-apps/app-source/fixture/key.pem",
    blob: "d97c5eada5d8c52079031eef0107a4430a9617c5",
    why: "a test app's fixture holding the word secret, which the app's own test proves its source listing leaves out",
  },
  {
    path: "apps/hosted/cloud/certificates/isrg-root-x1.pem",
    blob: "b85c8037f6b60976b2546fdbae88312c5246d9a3",
    why: "Let's Encrypt's public root certificate, read by the Cloud database binding",
  },
  {
    path: "apps/hosted/cloud/scripts/with-artifacts-token.sh",
    blob: "94130a675a6d74a728b901e8c3f7bbcf0a36103e",
    why: "a script that mints a token at run time; it holds none",
  },
  {
    path: "lab/test/breaks/lab-cli-git.git-uses-executor-credentials-only.json",
    blob: "90536385ca0f00e8b320387116dd8ea7a87232a6",
    why: "a break description naming the credential helper; it holds no credential",
  },
];

const keyTypes = ["id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "id_xmss"];
const sourceExtensions =
  "ts tsx mts cts js jsx mjs cjs rs go py java kt swift c h cc cpp hpp c++ cs rb php capnp".split(
    " ",
  );
const secretNames = (
  ".env* *.env .dev.vars .dev.vars.* .dev.vars* *.pem *.key *.p12 *.pfx *.keystore *.ppk .wrangler/ " +
  ".npmrc .netrc .pypirc .git-credentials .git/config .ssh/ .aws/ .gnupg/ credentials credentials.json " +
  "*credentials*.json secrets.json .secrets* *.secret"
).split(" ");
const tokenDirectories =
  ".token* token/ token.*/ *.token/ *-token/ *_token/ *-token.*/ *_token.*/".split(" ");
const uploadRules: ReadonlyArray<string> = secretNames
  .concat(
    keyTypes.flatMap((key) => [`${key}*`, `*[._-]${key}*`]),
    tokenDirectories,
  )
  .flatMap((pattern) => ["--exclude", pattern]);
const uploadExcludes: ReadonlyArray<string> = [
  ...uploadRules,
  "--include",
  "id_*.mcfunction",
  "--exclude",
  "id_*",
  ...sourceExtensions.flatMap((extension) => ["--include", `*token*.${extension}`]),
  ...["token", "token.*", "*.token", "*-token", "*_token", "*-token.*", "*_token.*"].flatMap(
    (pattern) => ["--exclude", pattern],
  ),
  "--exclude",
  ".local/",
  "--exclude",
  ".reference/",
];

interface Options {
  readonly command: ReadonlyArray<string>;
  readonly back: ReadonlyArray<string>;
  readonly env: ReadonlyArray<string>;
  readonly patch: boolean;
  readonly network: boolean;
  readonly out: string | undefined;
  readonly size: string;
  readonly shards: number;
  readonly maxMinutes: number;
}

interface Machine {
  readonly id: string;
  readonly name: string;
  readonly ssh: ReadonlyArray<string>;
  readonly target: string;
}

let ownLog: string | undefined;
const say = (line: string) => {
  process.stderr.write(`remote: ${line}\n`);
  if (ownLog === undefined) return;
  try {
    appendFileSync(ownLog, `${new Date().toISOString()} ${line}\n`);
  } catch (error) {
    ownLog = undefined;
    process.stderr.write(`remote: ${String(error)}\n`);
  }
};
function fail(line: string, code = 2): never {
  say(line);
  process.exit(code);
}
const started = Date.now();
const seconds = (from = started) => ((Date.now() - from) / 1000).toFixed(1);

const usage = `Usage:
  bun run remote [--patch] [--back PATH]... [--out DIR] [--env NAME=VALUE]... [--allow-network]
                 [--size large|xlarge|default] [--shards N] [--max-minutes M] -- COMMAND...
  bun run remote base       rebuild the saved snapshot ${baseSnapshot}
  bun run remote status     this repository's machines, the base and this month's spend
  bun run remote gc         delete this repository's machines that have stopped; never one that is up
  bun run remote delete ID  delete one machine that is up, only if this checkout started it
  bun run remote keep RUN   let a run go on although the command that started it was killed

Sends the current commit (git archive) and, with --patch, the uncommitted changes as a patch, to a
fresh boat.dev machine; runs COMMAND there with no network but loopback and its own containers;
streams its output; copies each --back PATH into this checkout; deletes the machine; exits with
COMMAND's status. --shards N runs COMMAND on N machines with {shard} and {shards} in its arguments
replaced by 1..N and N (bun run test --shard={shard}/{shards}), and merges the --back paths.
--out DIR copies the machine's $REMOTE_OUT, a directory outside the checkout for results that
must not live in a git work tree (journey evidence), into DIR here.
If only the starting command is killed, the run goes on by itself. It then waits 15 minutes for
bun run remote keep RUN, whose RUN it prints at the start and which may also be given in advance.
Kept, it runs to its end as before. Otherwise it saves its log and results in a folder it names at
the start, touches neither the checkout nor DIR, and deletes its machines. To end a run at once,
interrupt it (Ctrl-C, or SIGINT to its process).
--allow-network runs COMMAND with the machine's network instead: for diagnosing a suite that needs
it, never for a verdict.

The machine is rented. Never include work that must stay on our own machines in the current commit,
--patch, --env or COMMAND.

If git config executor.uploadcheck names a program, it is asked before anything is sent: it gets
"files ROOT", the paths below ROOT on stdin, each followed by a zero byte, and refuses with any exit
status but 0.

No machine is rented once the account's paid time is down to REMOTE_MINIMUM_DOLLARS (default 30) or
cannot be read, and a run that reaches that point saves its output and deletes its machines. The
repository's own suites (bun run test, check, journeys, ...) then run on this machine instead, from
a clean copy of the same commit and patch, without --max-minutes. Any other command is not started
here, because it was written for a machine that is thrown away; the exit status is then ${notRunStatus}.`;

const parse = (argv: ReadonlyArray<string>): Options => {
  const back: Array<string> = [];
  const env: Array<string> = [];
  let patch = false;
  let network = false;
  let out: string | undefined;
  let size = "large";
  let shards = 0;
  let maxMinutes = 120;
  let index = 0;
  const value = (flag: string) => {
    const next = argv[index + 1];
    if (next === undefined) fail(`${flag} needs a value`);
    index += 2;
    return next as string;
  };
  const done = (command: ReadonlyArray<string>): Options => ({
    command,
    back,
    env,
    patch,
    network,
    out,
    size,
    shards,
    maxMinutes,
  });
  while (index < argv.length) {
    const arg = argv[index] as string;
    if (arg === "--") return done(argv.slice(index + 1));
    if (arg === "--patch") {
      patch = true;
      index += 1;
    } else if (arg === "--allow-network") {
      network = true;
      index += 1;
    } else if (arg === "--out") out = resolve(value(arg));
    else if (arg === "--back") back.push(normalize(value(arg)).replace(/\/+$/u, ""));
    else if (arg === "--env") env.push(value(arg));
    else if (arg === "--size") size = value(arg);
    else if (arg === "--shards") shards = Number(value(arg));
    else if (arg === "--max-minutes") maxMinutes = Number(value(arg));
    else if (arg === "--help" || arg === "-h") {
      process.stdout.write(`${usage}\n`);
      process.exit(0);
    } else return done(argv.slice(index));
  }
  return fail(usage);
};

const run = (command: string, args: ReadonlyArray<string>, options: SpawnSyncOptions = {}) => {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 2 ** 30, ...options });
  if (result.error) fail(`${command}: ${result.error.message}`, 1);
  return result;
};
const must = (command: string, args: ReadonlyArray<string>, options: SpawnSyncOptions = {}) => {
  const result = run(command, args, options);
  if (result.status !== 0)
    fail(`${command} ${args.slice(0, 3).join(" ")} failed: ${String(result.stderr).trim()}`, 1);
  return String(result.stdout);
};

const key = process.env.BOAT_API_KEY;
delete process.env.BOAT_API_KEY;

class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const parsed = (text: string): Record<string, unknown> | undefined => {
  if (text === "") return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

const request = async (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
  tries = 5,
) => {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(`${api}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(120_000),
    }).catch((error: unknown) => ({ status: 0, error }));
    if ("error" in response) {
      if (attempt < tries) continue;
      throw new ApiError(`boat API ${method} ${path}: ${String(response.error)}`, 0, "");
    }
    const json = await response.text().then(
      (text) => parsed(text),
      () => undefined,
    );
    if (response.ok && json !== undefined) return json;
    if (response.ok) {
      if (attempt < tries && (method !== "POST" || headers["Idempotency-Key"] !== undefined))
        continue;
      throw new ApiError(`boat API ${method} ${path}: the answer could not be read`, 0, "");
    }
    const retry = response.status >= 500 || response.status === 429;
    if (
      retry &&
      attempt < tries &&
      (method === "GET" || method === "DELETE" || headers["Idempotency-Key"] !== undefined)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      continue;
    }
    const error = (json?.error ?? json ?? {}) as Record<string, unknown>;
    throw new ApiError(
      `boat API ${method} ${path}: HTTP ${response.status} ${String(error.code ?? "")} ${String(error.message ?? "")}`,
      response.status,
      String(error.code ?? ""),
    );
  }
};

const sandbox = async (id: string) => {
  const answer = await request("GET", `/sandboxes/${id}`);
  return answer.sandbox as Record<string, unknown>;
};

const ready = async (id: string, signal: AbortSignal) => {
  for (let wait = 0; wait < 600; wait += 2) {
    signal.throwIfAborted();
    const state = String((await sandbox(id)).state);
    if (["ready", "idle", "running"].includes(state)) return;
    if (state === "error") throw new Error(`sandbox ${id} is in error`);
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`sandbox ${id} was not ready after 600 s`);
};

const remove = async (id: string) =>
  request("DELETE", `/sandboxes/${id}`, undefined, { "X-Ascii-Confirm-Delete": id }).then(
    () => true,
    (error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return true;
      say(
        `could not delete ${id}: ${String(error)}; it stops by itself within ten minutes once nothing uses it, and bun run remote gc deletes it then`,
      );
      return false;
    },
  );

const readBalance = async (): Promise<Reading> => {
  for (let attempt = 1; ; attempt += 1) {
    const dollars = await fetch(`${api}/limits`, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(15_000),
    })
      .then(async (response) => (response.ok ? dollarsLeft(await response.json()) : undefined))
      .catch(() => undefined);
    if (dollars !== undefined || attempt === 3) return { at: Date.now(), dollars };
    await new Promise((resolve) => setTimeout(resolve, 3000 * attempt));
  }
};

class OutOfTime extends Error {}
class Interrupted extends Error {}
class Unwanted extends Error {}

const starterCheckMs = 30_000;

interface Alone {
  readonly standing: () => Standing;
  readonly settle: () => Promise<void>;
  readonly folder: string;
  readonly end: () => void;
}

const watchStarter = (work: string, deadline: number, halt: AbortController): Alone => {
  const folder = ownFolderOf(work);
  let standing: Standing = atStart;
  const staged = process.env.REMOTE_STAGED;
  if (staged === undefined)
    return { standing: () => standing, settle: async () => {}, folder, end: () => {} };
  const starter = readIdentity(join(staged, identityFile)) ?? { pid: 0, at: "" };
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
  say(
    `if this command is killed, the run goes on by itself: "bun run remote keep ${work}" within ${takeOverMs / 60_000} minutes keeps it; otherwise it saves its output in ${folder} and deletes its machines`,
  );
  const attempt = <A>(action: () => A, otherwise: A): A => {
    try {
      return action();
    } catch (error) {
      say(String(error));
      return otherwise;
    }
  };
  const isKept = () =>
    attempt(() => {
      const file = join(work, endingFile);
      return existsSync(file) && readFileSync(file, "utf8") === "kept";
    }, false);
  const close = () => attempt(() => decide(work, "closed"), isKept() ? "kept" : "closed");
  const enter = (next: Standing) => {
    const before = standing;
    standing = next.kind === "lapsed" && close() === "kept" ? { kind: "kept" } : next;
    if (standing.kind === before.kind) return;
    if (before.kind === "started") {
      process.on("exit", () => rmSync(work, { recursive: true, force: true }));
      if (standing.kind !== "started")
        attempt(() => {
          mkdirSync(folder, { recursive: true, mode: 0o700 });
          ownLog = join(folder, "runner.log");
        }, undefined);
    }
    if (standing.kind === "alone")
      say(
        `the command that started this run is gone; it goes on by itself until ${new Date(standing.until).toISOString()}. Still wanted? bun run remote keep ${work}`,
      );
    if (standing.kind === "kept")
      say("the command that started this run is gone, and the run is still wanted: it goes on");
    if (standing.kind === "lapsed")
      halt.abort(
        new Unwanted("the command that started this run is gone, and nobody asked to keep it"),
      );
  };
  const check = () =>
    enter(
      standingAfter(standing, {
        look: lookAt(starter, startOf(starter.pid)),
        wanted: isKept(),
        now: Date.now(),
        deadline,
      }),
    );
  const settle = async () => {
    for (let look = 0; look < 5; look += 1) {
      check();
      if (standing.kind !== "started" || !standing.missed) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (standing.kind === "alone" && close() === "kept") enter({ kind: "kept" });
  };
  const timer = setInterval(check, starterCheckMs);
  return { standing: () => standing, settle, folder, end: () => clearInterval(timer) };
};

const watchBalance = (halt: AbortController, first: Reading) => {
  const readings: Array<Reading> = [first];
  const timer = setInterval(() => {
    void readBalance().then((reading) => {
      readings.push(reading);
      const why = stopReason(readings, minimumDollars, "during");
      if (why !== undefined) halt.abort(new OutOfTime(why));
    });
  }, heartbeatMs);
  return () => clearInterval(timer);
};

const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
const onSignals = (then: (signal: NodeJS.Signals) => void) => {
  for (const signal of signals) {
    process.removeAllListeners(signal);
    process.on(signal, () => then(signal));
  }
};

const beforeRenting = async (machines: number) => {
  const reading = await readBalance();
  const { at, dollars } = reading;
  const refused = stopReason(
    [{ at, dollars: dollars === undefined ? undefined : dollars - machines * dollarsPerStart }],
    minimumDollars,
    "before",
  );
  return { reading, refused };
};

const rentedAs = async (name: string, rental: string) => {
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const list = await request("GET", `/sandboxes?limit=200&namePrefix=${name}`).catch(() => ({}));
    const found = ((list as Record<string, unknown>).sandboxes ?? []) as Array<
      Record<string, unknown>
    >;
    const own = found.find(
      (vm) => (vm.labels as Record<string, string> | undefined)?.rental === rental,
    );
    if (own !== undefined) return String(own.id);
    await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
  }
  return undefined;
};

const rent = async (
  name: string,
  { labels, ...body }: Record<string, unknown> & { readonly labels: Record<string, string> },
  signal: AbortSignal,
) => {
  const rental = randomBytes(16).toString("hex");
  const headers = { "Idempotency-Key": rental };
  const whole = { ...body, name, labels: { ...labels, rental } };
  let perhapsRented = false;
  for (let attempt = 1; ; attempt += 1) {
    if (signal.aborted || attempt > 5) {
      const id = perhapsRented ? await rentedAs(name, rental) : undefined;
      if (id !== undefined) return id;
      signal.throwIfAborted();
      throw new Error(`${name} could not be rented after ${attempt - 1} tries`);
    }
    const answer = await request("POST", "/sandboxes", whole, headers, 1).catch(
      (error: unknown) => {
        if (error instanceof ApiError) return error;
        throw error;
      },
    );
    if (!(answer instanceof ApiError)) {
      const id = (answer.sandbox as Record<string, unknown> | undefined)?.id;
      if (typeof id === "string") return id;
      perhapsRented = true;
    } else if (answer.status === 402) throw new OutOfTime("the account has no machine time left");
    else if (
      answer.status === 0 ||
      answer.status >= 500 ||
      answer.code === "idempotency_in_progress"
    )
      perhapsRented = true;
    else if (answer.status !== 429 && !perhapsRented) throw answer;
    await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
  }
};

const giveBack = async (id: string, name: string, since: number) => {
  const spent = cost(id, since);
  if (!(await remove(id))) return;
  const dollars = await Promise.race([
    spent,
    new Promise<number>((resolve) => setTimeout(() => resolve(Number.NaN), 5000).unref()),
  ]);
  say(`deleted ${name}${Number.isNaN(dollars) ? "" : ` ($${dollars.toFixed(4)})`}`);
};

const cost = async (id: string, since: number) => {
  const usage = await request(
    "GET",
    `/sandboxes/${id}/usage?since=${Math.floor(since / 1000)}`,
  ).catch(() => ({}));
  return Number((usage as Record<string, unknown>).dollars ?? Number.NaN);
};

const makeKey = (work: string) => {
  must("ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "",
    "-C",
    "executor-next remote",
    "-f",
    join(work, "key"),
  ]);
};

const connect = async (
  id: string,
  name: string,
  work: string,
  signal: AbortSignal,
): Promise<Machine> => {
  const keyFile = join(work, "key");
  const answer = await request("POST", `/sandboxes/${id}/sshkey`, {
    key: readFileSync(`${keyFile}.pub`, "utf8").trim(),
  });
  const endpoint = String(answer.sshEndpoint);
  const host = endpoint.slice(0, endpoint.lastIndexOf(":"));
  const port = endpoint.slice(endpoint.lastIndexOf(":") + 1);
  const known = join(work, `known-${id}`);
  writeFileSync(known, `${id} ${String(answer.hostKey)}\n`);
  const sshOptions = [
    "IdentitiesOnly=yes",
    "BatchMode=yes",
    "LogLevel=ERROR",
    `UserKnownHostsFile=${known}`,
    `HostKeyAlias=${id}`,
    "StrictHostKeyChecking=yes",
    "ConnectTimeout=20",
    "ServerAliveInterval=15",
    "ServerAliveCountMax=4",
    "ControlMaster=auto",
    `ControlPath=${work}/cm-${id}`,
    "ControlPersist=120",
  ];
  const ssh = ["-i", keyFile, "-p", port, ...sshOptions.flatMap((option) => ["-o", option])];
  const target = `user@${host}`;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    signal.throwIfAborted();
    if ((await exec("ssh", [...ssh, target, "true"], undefined, signal)).status === 0)
      return { id, name, ssh, target };
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
  throw new Error(`no SSH to ${name} (${endpoint})`);
};

interface Exit {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

const exec = (command: string, args: ReadonlyArray<string>, tag?: string, signal?: AbortSignal) =>
  new Promise<Exit>((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], signal });
    const out: Array<Buffer> = [];
    const err: Array<Buffer> = [];
    const relay = (chunk: Buffer) => {
      if (tag === undefined) return;
      for (const line of chunk
        .toString("utf8")
        .split("\n")
        .filter((item) => item !== ""))
        process.stderr.write(`${tag}${line}\n`);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      out.push(chunk);
      relay(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      err.push(chunk);
      relay(chunk);
    });
    child.on("error", (error) => resolve({ status: 127, stdout: "", stderr: error.message }));
    child.on("close", (code) =>
      resolve({
        status: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      }),
    );
  });

const copying = async (args: ReadonlyArray<string>, signal?: AbortSignal) => {
  for (let attempt = 1; ; attempt += 1) {
    const got = await exec("rsync", args, undefined, signal);
    if (got.status === 0 || attempt === 3 || signal?.aborted === true) return got;
    await new Promise((resolve) => setTimeout(resolve, 3000 * attempt));
  }
};

const remote = (machine: Machine, command: string, tag?: string, signal?: AbortSignal) =>
  exec("ssh", [...machine.ssh, machine.target, command], tag, signal);
const rsyncShell = (machine: Machine) => [
  "-e",
  `ssh ${machine.ssh.map((arg) => `'${arg}'`).join(" ")}`,
];

const hidden = (root: string, rules: ReadonlyArray<string>) =>
  String(run("rsync", ["-a", "--list-only", "--debug=FILTER1", ...rules, `${root}/`]).stdout)
    .split("\n")
    .flatMap((line) => {
      const match = /^\[sender\] hiding (?:file|directory) (.*) because of pattern /u.exec(line);
      return match ? [match[1] as string] : [];
    });

const stageTree = (root: string, treeish: string, work: string) => {
  if (spawnSync("rsync", ["--version"]).error !== undefined)
    fail(
      "rsync is not installed; the upload rules are rsync filters, so nothing can be judged without it",
      1,
    );
  const files = join(work, "run");
  mkdirSync(files);
  const archive = spawnSync("git", ["-C", root, "archive", "--format=tar", treeish], {
    maxBuffer: 2 ** 31,
  });
  if (archive.status !== 0) fail(`git archive ${treeish} failed`, 1);
  must("tar", ["-x", "-C", files], { input: archive.stdout });
  const passes = allowed.filter(
    (file) =>
      String(run("git", ["-C", root, "rev-parse", `${treeish}:${file.path}`]).stdout).trim() ===
      file.blob,
  );
  const rules = [...passes.flatMap((file) => ["--include", `/${file.path}`]), ...uploadExcludes];
  const left = hidden(files, rules);
  if (left.length > 0)
    fail(
      `the commit holds paths the upload rules never send (secret-like names, .local/ or .reference/):\n  ${left.join("\n  ")}\n` +
        "Rename them, or, after checking each holds no secret, pin it with its blob hash in scripts/remote.ts `allowed`.",
    );
  return { files, rules };
};

const filesIn = (root: string): ReadonlyArray<string> =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)));

const ownCheck = (): string | undefined => {
  const asked = run("git", ["config", "--get", "executor.uploadcheck"]);
  if (asked.status === 1) return undefined;
  const check = String(asked.stdout).trim();
  if (asked.status !== 0 || check === "")
    fail("nothing was sent: git config executor.uploadcheck could not be read, or is empty", 1);
  return check;
};

const askOwnCheck = (check: string, root: string, names: ReadonlyArray<string>) => {
  if (names.length === 0) return;
  const said = run(check, ["files", root], { input: names.map((name) => `${name}\0`).join("") });
  if (said.status !== 0)
    fail(
      `nothing was sent: the check in git config executor.uploadcheck refused it: ${String(said.stderr).trim()}`,
    );
};

const uploadCheck = () => {
  const root = must("git", ["rev-parse", "--show-toplevel"]).trim();
  const tree = must("git", ["-C", root, "write-tree"]).trim();
  const work = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "remote-upload-check-"));
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  stageTree(root, tree, work);
  say("every tracked path is one bun run remote sends");
};

interface Staged {
  readonly root: string;
  readonly commit: string;
  readonly tree: string;
  readonly branch: string;
  readonly rules: ReadonlyArray<string>;
  readonly patch: string | undefined;
}

const stage = (options: Options, work: string): Staged => {
  const staged = stageFiles(options, work);
  copyFileSync(vmScript, join(work, "vm.sh"));
  const check = ownCheck();
  if (check === undefined) return staged;
  askOwnCheck(check, join(work, "run"), filesIn(join(work, "run")));
  askOwnCheck(check, work, ["commit", "vm.sh", ...(staged.patch === undefined ? [] : ["patch"])]);
  return staged;
};

const longestRunMs = 6 * 3600_000;

const ownerFile = "made-by-bun-run-remote";

const ownerOf = (work: string): number | undefined => {
  const file = join(work, ownerFile);
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) return undefined;
  const pid = Number(readFileSync(file, "utf8"));
  return Number.isSafeInteger(pid) && pid > 1 ? pid : undefined;
};

const lives = (pid: number) => run("ps", ["-o", "pid=", "-p", String(pid)]).status !== 1;

const clearLeftWork = () => {
  for (const root of workRoots(tmpdir())) {
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      const work = join(root, name);
      if (!isWork(work)) continue;
      const left = lstatSync(work, { throwIfNoEntry: false });
      if (left?.isDirectory() !== true || left.uid !== process.getuid?.()) continue;
      const users = [identityFile, runnerFile]
        .map((file) => readIdentity(join(work, file)))
        .filter((user) => user !== undefined);
      const owner = ownerOf(work);
      const looks =
        users.length > 0
          ? users.map((user) => lookAt(user, startOf(user.pid)))
          : owner === undefined || lives(owner)
            ? []
            : ["gone" as const];
      if (mayClear({ age: Date.now() - left.mtimeMs, known: users.length > 0, looks }))
        rmSync(work, { recursive: true, force: true });
    }
  }
};

const newWork = () => {
  clearLeftWork();
  const work = mkdtempSync(join(workRoot(tmpdir()), "xnr-"));
  chmodSync(work, 0o700);
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  writeFileSync(join(work, ownerFile), String(process.pid));
  if (!writeIdentity(join(work, identityFile)))
    fail("this process could not be looked up, so nobody could tell later that it is gone", 1);
  return work;
};

const startedBy = (pid: number) => {
  for (let at = process.ppid; at > 1;) {
    if (at === pid) return true;
    at = Number(String(run("ps", ["-o", "ppid=", "-p", String(at)]).stdout).trim());
  }
  return false;
};

const startOf = (pid: number): string | undefined | "gone" => {
  if (process.platform === "linux") {
    try {
      return startedAt(readFileSync(`/proc/${pid}/stat`, "utf8"));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return (code === "ENOENT" || code === "ESRCH") && existsSync("/proc/self/stat")
        ? "gone"
        : undefined;
    }
  }
  const asked = spawnSync("ps", ["-o", "stat=,lstart=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  });
  if (asked.error !== undefined) return undefined;
  const [, state, start] = /^(\S+)\s+(\S.*)$/u.exec(asked.stdout.trim()) ?? [];
  if (asked.status === 0 && start !== undefined) return state?.startsWith("Z") ? "gone" : start;
  return asked.status === 1 && asked.stdout.trim() === "" && asked.stderr.trim() === ""
    ? "gone"
    : undefined;
};

const identityFile = "starter";
const runnerFile = "runner";
const endingFile = "ending";

const writeIdentity = (file: string) => {
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const at = startOf(process.pid);
    if (at === undefined || at === "gone") continue;
    writeFileSync(file, JSON.stringify({ pid: process.pid, at }));
    return true;
  }
  return false;
};

const readIdentity = (file: string): Started | undefined => {
  if (lstatSync(file, { throwIfNoEntry: false })?.isFile() !== true) return undefined;
  const { pid, at } = parsed(readFileSync(file, "utf8")) ?? {};
  return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 1 && typeof at === "string"
    ? { pid, at }
    : undefined;
};

const decide = (work: string, ending: "kept" | "closed"): "kept" | "closed" => {
  const file = join(work, endingFile);
  const own = join(work, `${endingFile}-${process.pid}-${ending}`);
  writeFileSync(own, ending);
  try {
    linkSync(own, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return readFileSync(file, "utf8") === "kept" ? "kept" : "closed";
};

const keep = (work: string | undefined) => {
  if (work === undefined || !isWork(work))
    fail(
      "Usage: bun run remote keep RUN, the .../xnr-... that bun run remote printed at the start",
    );
  const own = lstatSync(work, { throwIfNoEntry: false });
  const runner =
    own?.isDirectory() === true && own.uid === process.getuid?.()
      ? readIdentity(join(work, runnerFile))
      : undefined;
  if (runner === undefined || lookAt(runner, startOf(runner.pid)) !== "here")
    fail(`${work} is not a run that is still going on this machine; there is nothing to keep`, 1);
  if (decide(work, "kept") !== "kept")
    fail(`${work} is ending already; what it saved is in ${ownFolderOf(work)}`, 1);
  process.stdout.write(`${work} goes on to its end, also without the command that started it\n`);
};

const ownFolderOf = (work: string) => join(dirname(work), `remote-${basename(work)}`);

const stageAhead = (options: Options) => {
  const work = newWork();
  writeFileSync(join(work, "staged.json"), JSON.stringify(stage(options, work)));
  return work;
};

const stagedFor = (options: Options): { readonly work: string; readonly staged: Staged } => {
  const given = process.env.REMOTE_STAGED;
  const owner = given === undefined ? undefined : ownerOf(given);
  const ready = given !== undefined && owner !== undefined && startedBy(owner);
  const work = ready ? given : newWork();
  if (!writeIdentity(join(work, runnerFile)))
    fail("this process could not be looked up, so nobody could tell later that it is gone", 1);
  return {
    work,
    staged: ready
      ? (JSON.parse(readFileSync(join(work, "staged.json"), "utf8")) as Staged)
      : stage(options, work),
  };
};

const stageFiles = (options: Options, work: string): Staged => {
  const root = must("git", ["rev-parse", "--show-toplevel"]).trim();
  const commit = must("git", ["-C", root, "rev-parse", "HEAD"]).trim();
  const tree = must("git", ["-C", root, "rev-parse", "HEAD^{tree}"]).trim();
  const branch =
    String(run("git", ["-C", root, "symbolic-ref", "--short", "HEAD"]).stdout).trim() || "detached";
  const { rules } = stageTree(root, "HEAD", work);
  writeFileSync(
    join(work, "commit"),
    spawnSync("git", ["-C", root, "cat-file", "commit", "HEAD"]).stdout,
  );
  const dirty = must("git", ["-C", root, "status", "--porcelain"]).trim();
  if (!options.patch) {
    if (dirty !== "")
      say("the checkout has uncommitted changes; they are not sent (pass --patch to send them)");
    return { root, commit, tree, branch, rules, patch: undefined };
  }
  return { root, commit, tree, branch, rules, patch: writePatch(root, work) };
};

const writePatch = (root: string, work: string) => {
  const index = join(work, "index");
  const realIndex = must("git", [
    "-C",
    root,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index",
  ]).trim();
  if (existsSync(realIndex)) copyFileSync(realIndex, index);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  must("git", ["-C", root, "add", "-A"], { env });
  const paths = must("git", ["-C", root, "diff", "--cached", "--name-only", "-z", "HEAD"], { env })
    .split("\0")
    .filter((path) => path !== "");
  const names = join(work, "patch-names");
  for (const path of paths) {
    mkdirSync(dirname(join(names, path)), { recursive: true });
    writeFileSync(join(names, path), "");
  }
  const refused = paths.length === 0 ? [] : hidden(names, uploadExcludes);
  if (refused.length > 0)
    fail(`the patch would send paths the upload rules never send:\n  ${refused.join("\n  ")}`);
  const patch = spawnSync("git", ["-C", root, "diff", "--cached", "--binary", "HEAD"], {
    env,
    maxBuffer: 2 ** 31,
  });
  if (patch.status !== 0) fail("git diff for the patch failed", 1);
  writeFileSync(join(work, "patch"), patch.stdout);
  say(`patch: ${paths.length} paths, ${(patch.stdout.length / 1024).toFixed(0)} KiB`);
  return join(work, "patch");
};

const upload = async (machine: Machine, staged: Staged, work: string, signal: AbortSignal) => {
  const t0 = Date.now();
  const mk = await remote(machine, "rm -rf /tmp/xn && mkdir -p /tmp/xn/run", undefined, signal);
  if (mk.status !== 0) throw new Error(`could not make /tmp/xn on ${machine.name}`);
  const sent = await exec(
    "rsync",
    [
      "-az",
      "--stats",
      ...rsyncShell(machine),
      ...staged.rules,
      `${join(work, "run")}/`,
      `${machine.target}:/tmp/xn/run/`,
    ],
    undefined,
    signal,
  );
  if (sent.status !== 0) throw new Error(`rsync to ${machine.name} failed: ${sent.stderr}`);
  const extras = [
    join(work, "vm.sh"),
    join(work, "commit"),
    ...(staged.patch ? [staged.patch] : []),
  ];
  const more = await exec(
    "rsync",
    ["-a", ...rsyncShell(machine), ...extras, `${machine.target}:/tmp/xn/`],
    undefined,
    signal,
  );
  if (more.status !== 0)
    throw new Error(`rsync of the job files to ${machine.name} failed: ${more.stderr}`);
  const bytes = /Total transferred file size: ([\d,]+)/u.exec(String(sent.stdout))?.[1] ?? "?";
  return { seconds: (Date.now() - t0) / 1000, bytes };
};

const follow = async (
  machine: Machine,
  pid: string,
  tag: string,
  onFirst: () => void,
  signal: AbortSignal,
) => {
  let first = true;
  let from = "+1";
  for (;;) {
    await new Promise<void>((resolve) => {
      const tail = spawn(
        "ssh",
        [
          ...machine.ssh,
          machine.target,
          `tail -n ${from} -F --pid=${pid} /tmp/xn/job.log 2>/dev/null`,
        ],
        {
          stdio: ["ignore", "pipe", "inherit"],
          signal,
        },
      );
      let rest = "";
      tail.stdout.on("data", (chunk: Buffer) => {
        if (first) {
          first = false;
          onFirst();
        }
        if (tag === "") {
          process.stdout.write(chunk);
          return;
        }
        const lines = (rest + chunk.toString("utf8")).split("\n");
        rest = lines.pop() ?? "";
        for (const line of lines) process.stdout.write(`${tag}${line}\n`);
      });
      tail.on("error", () => resolve());
      tail.on("close", () => {
        if (rest !== "") process.stdout.write(`${tag}${rest}\n`);
        resolve();
      });
    });
    const state = await remote(
      machine,
      `if kill -0 ${pid} 2>/dev/null; then echo running; else cat /tmp/xn/job.exit 2>/dev/null || echo lost; fi`,
    );
    const text = String(state.stdout).trim();
    if (state.status === 0 && /^\d+$/u.test(text)) return Number(text);
    signal.throwIfAborted();
    if (state.status === 0 && text === "running") {
      say(`${tag}reconnecting to the log`);
      from = "0";
      continue;
    }
    const vm = await sandbox(machine.id).catch(() => ({ state: "gone" }));
    if (!["ready", "idle", "running"].includes(String(vm.state))) {
      say(
        `${tag}the machine is ${String(vm.state)}: it stopped (its --max-minutes deadline or the idle stop)`,
      );
      return 124;
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
    from = "0";
  }
};

const fetchBack = async (
  machine: Machine,
  paths: ReadonlyArray<string>,
  into: string,
  signal?: AbortSignal,
) => {
  let complete = true;
  for (const path of paths) {
    const look = () =>
      remote(machine, `test -e /tmp/xn/run/${shellQuote(path)}`, undefined, signal);
    let exists = await look();
    if (exists.status > 1 && signal?.aborted !== true) exists = await look();
    if (exists.status !== 0) {
      say(`${machine.name}: no ${path} to copy back`);
      complete &&= exists.status === 1;
      continue;
    }
    mkdirSync(dirname(join(into, path)), { recursive: true });
    const got = await copying(
      [
        "-az",
        ...rsyncShell(machine),
        `${machine.target}:/tmp/xn/run/${path}`,
        dirname(join(into, path)),
      ],
      signal,
    );
    if (got.status !== 0) {
      say(`${machine.name}: could not copy back ${path}: ${got.stderr}`);
      complete = false;
    }
  }
  return complete;
};

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const isLabSummary = (
  value: unknown,
): value is Record<string, unknown> & { tests: Array<unknown> } =>
  typeof value === "object" &&
  value !== null &&
  Array.isArray((value as { tests?: unknown }).tests) &&
  "passed" in value;

interface LabTest {
  readonly file: string;
  readonly name: string;
  readonly state: string;
}

const mergeLab = (summaries: ReadonlyArray<Record<string, unknown>>) => {
  const list = (key: string) =>
    summaries.flatMap((summary) => (summary[key] as Array<unknown> | undefined) ?? []);
  const unique = (key: string) =>
    [...new Set(list(key).map((item) => JSON.stringify(item)))].map(
      (item) => JSON.parse(item) as unknown,
    );
  const tests = (list("tests") as Array<LabTest>).toSorted((a, b) =>
    a.file === b.file ? a.name.localeCompare(b.name) : a.file.localeCompare(b.file),
  );
  const modulesFailed = unique("modulesFailed");
  const networks = [...new Set(summaries.map((summary) => String(summary.network)))];
  const { shard: _shard, ...first } = summaries[0] ?? {};
  return {
    ...first,
    ...(summaries.some((summary) => summary.workers !== undefined)
      ? {
          workers: summaries.reduce((total, summary) => total + Number(summary.workers ?? 0), 0),
        }
      : {}),
    network: networks.length === 1 ? networks[0] : `mixed: ${networks.join(", ")}`,
    shards: summaries.length,
    passed: tests.filter((test) => test.state === "passed").length,
    failed: tests.filter((test) => test.state === "failed").length + modulesFailed.length,
    breaches: unique("breaches"),
    unhandledErrors: unique("unhandledErrors"),
    tests,
    modulesFailed,
    tripwires: unique("tripwires").toSorted((a, b) => {
      const [left, right] = [JSON.stringify(a), JSON.stringify(b)];
      return left < right ? -1 : left > right ? 1 : 0;
    }),
  };
};

const merge = (shardDirs: ReadonlyArray<string>, into: string) => {
  const files = new Map<string, Array<string>>();
  const walk = (root: string, dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(root, full);
      else files.set(relative(root, full), [...(files.get(relative(root, full)) ?? []), full]);
    }
  };
  for (const dir of shardDirs) if (existsSync(dir)) walk(dir, dir);
  for (const [path, copies] of files) {
    const target = join(into, path);
    mkdirSync(dirname(target), { recursive: true });
    const contents = copies.map((copy) => readFileSync(copy));
    if (contents.every((content) => content.equals(contents[0] as Buffer))) {
      writeFileSync(target, contents[0] as Buffer);
      continue;
    }
    const parsed = contents.map((content) => {
      try {
        return JSON.parse(content.toString("utf8")) as unknown;
      } catch {
        return undefined;
      }
    });
    if (parsed.every(isLabSummary)) {
      writeFileSync(target, `${JSON.stringify(mergeLab(parsed), null, 2)}\n`);
      say(`merged ${copies.length} lab results into ${path}`);
      continue;
    }
    copies.forEach((copy, index) =>
      copyFileSync(
        copy,
        `${target}.shard-${shardDirs.findIndex((dir) => copy.startsWith(dir)) + 1 || index + 1}`,
      ),
    );
    say(`${path} differs between shards; kept each as ${path}.shard-N`);
  }
};

const machinesOf = async (namePrefix: string): Promise<ReadonlyArray<RemoteMachine>> => {
  const list = await request("GET", `/sandboxes?limit=200&namePrefix=${namePrefix}`);
  return ((list.sandboxes ?? []) as Array<Record<string, unknown>>).map((vm) => ({
    id: String(vm.id),
    name: String(vm.name),
    state: String(vm.state),
    role: (vm.labels as Record<string, string> | undefined)?.[label],
  }));
};

const sweep = async () => {
  const { deleted } = sweepOf(await machinesOf(`${prefix}run-`));
  for (const vm of deleted) await remove(vm.id);
  if (deleted.length > 0)
    say(`deleted ${deleted.length} stopped run machines left by earlier runs`);
};

const collect = async (
  machine: Machine,
  options: Options,
  into: string,
  out: string | undefined,
  tag: string,
  signal?: AbortSignal,
) => {
  const complete = await fetchBack(machine, options.back, into, signal);
  if (out === undefined) return complete;
  mkdirSync(out, { recursive: true });
  const copyAt = Date.now();
  const got = await copying(
    ["-az", "--stats", ...rsyncShell(machine), `${machine.target}:${machineOut}/`, `${out}/`],
    signal,
  );
  if (got.status !== 0) say(`${tag}could not copy back $REMOTE_OUT: ${got.stderr}`);
  else
    say(
      `${tag}copied $REMOTE_OUT (${/Total file size: ([\d,]+)/u.exec(got.stdout)?.[1] ?? "?"} bytes) in ${seconds(copyAt)} s`,
    );
  return complete && got.status === 0;
};

const copyLog = (machine: Machine, into: string, signal?: AbortSignal) =>
  copying(["-az", ...rsyncShell(machine), `${machine.target}:/tmp/xn/job.log`, into], signal);

const saveStopped = async (machine: Machine, options: Options, folder?: string) => {
  const limit = AbortSignal.timeout(saveMs);
  try {
    const into = folder ?? mkdtempSync(join(tmpdir(), "remote-stopped-"));
    mkdirSync(into, { recursive: true });
    const log = await copyLog(machine, `${into}/`, limit);
    const out = options.out === undefined ? undefined : join(into, "out");
    const rest = await collect(machine, options, into, out, "", limit);
    say(
      log.status === 0 && rest
        ? `${machine.name}: what it had written so far is in ${into}`
        : `${machine.name}: only a part of what it had written could be saved, in ${into}`,
    );
  } catch (error) {
    say(`${machine.name}: what it had written could not be saved: ${String(error)}`);
  }
};

const wordsOf = (options: Options, shard: number, count: number) =>
  options.command.map((word) =>
    word.replaceAll("{shard}", String(shard)).replaceAll("{shards}", String(count)),
  );

interface Handover {
  readonly why: string;
  readonly commit: string;
  readonly patch: string | undefined;
  readonly env: ReadonlyArray<string>;
}

const ofThisMachine =
  /^(PATH|HOME|USER|LOGNAME|SHELL|TERM|TZ|LANG|LC_\w+|XDG_\w+|DOCKER_\w+|BUN_INSTALL\w*|PLAYWRIGHT_BROWSERS_PATH)$/u;

const runHere = async (options: Options, handover: Handover): Promise<never> => {
  say(`${handover.why}, so no rented machine runs this. This is not a result of the command`);
  const refused = runsHere(options.command, handover.env, machineOut);
  if (refused !== undefined) {
    say(`not started here either: ${refused}. Nothing ran to a verdict; exit ${notRunStatus}`);
    return process.exit(notRunStatus);
  }
  const { commit, patch } = handover;
  const root = must("git", ["rev-parse", "--show-toplevel"]).trim();
  const work = mkdtempSync(join(tmpdir(), "xnh-"));
  const count = Math.max(1, options.shards);
  const treeOf = (shard: number) => join(work, `checkout-${shard}`);
  const drop = (shard: number) => {
    if (existsSync(treeOf(shard)))
      spawnSync("git", ["-C", root, "worktree", "remove", "--force", treeOf(shard)]);
  };
  process.on("exit", () => {
    for (let shard = 1; shard <= count; shard += 1) drop(shard);
    rmSync(work, { recursive: true, force: true });
  });
  let child: ReturnType<typeof spawn> | undefined;
  let interrupted = false;
  const signalChild = (signal: NodeJS.Signals) => {
    if (child?.pid === undefined) return;
    try {
      process.kill(-child.pid, signal);
    } catch {
      child = undefined;
    }
  };
  onSignals((signal) => {
    interrupted = true;
    say(`${signal}: ending the command`);
    signalChild(signal);
    setTimeout(() => signalChild("SIGKILL"), 10_000).unref();
  });
  const start = async (
    shard: number,
    command: string,
    args: ReadonlyArray<string>,
    env: Record<string, string>,
    output: "inherit" | "ignore",
  ) => {
    const temporary = join(work, `tmp-${shard}`);
    mkdirSync(temporary, { recursive: true });
    const code = await new Promise<number>((resolve) => {
      child = spawn(command, args, {
        cwd: treeOf(shard),
        detached: true,
        stdio: ["ignore", output, "inherit"],
        env: {
          ...Object.fromEntries(
            Object.entries(process.env).filter(([name]) => ofThisMachine.test(name)),
          ),
          ...env,
          TMPDIR: temporary,
        },
      });
      child.on("error", (error) => {
        say(`${command}: ${error.message}`);
        resolve(127);
      });
      child.on("close", (status) => resolve(status ?? 1));
    });
    signalChild("SIGKILL");
    child = undefined;
    if (interrupted) process.exit(130);
    return code;
  };
  const given = Object.fromEntries(
    handover.env.map((pair) => [
      pair.slice(0, pair.indexOf("=")),
      pair.slice(pair.indexOf("=") + 1),
    ]),
  );
  say(
    `running on this machine, from a clean copy of ${commit.slice(0, 10)}${patch === undefined ? "" : " with the patch"}`,
  );
  const outOf = (shard: number) => join(work, `out-${shard}`);
  const codes: Array<number> = [];
  for (let shard = 1; shard <= count; shard += 1) {
    const tag = count > 1 ? `[s${shard}] ` : "";
    must("git", ["-C", root, "worktree", "add", "--detach", treeOf(shard), commit]);
    if (patch !== undefined && statSync(patch).size > 0)
      must("git", ["-C", treeOf(shard), "apply", "--binary", "--whitespace=nowarn", patch]);
    if ((await start(shard, "bun", ["install", "--frozen-lockfile"], {}, "ignore")) !== 0)
      fail("bun install failed in the clean copy; the command did not run", notRunStatus);
    mkdirSync(outOf(shard), { recursive: true });
    const [command = "", ...args] = wordsOf(options, shard, count).map((word) =>
      word.replaceAll(machineOut, outOf(shard)),
    );
    const code = await start(
      shard,
      command,
      args,
      {
        ...given,
        REMOTE_OUT: outOf(shard),
        REMOTE_SHARD: String(shard),
        REMOTE_SHARDS: String(count),
      },
      "inherit",
    );
    say(`${tag}exit ${code} on this machine`);
    codes.push(code);
    const into = count > 1 ? join(work, `shard-${shard}`) : root;
    for (const path of options.back) {
      if (!existsSync(join(treeOf(shard), path))) {
        say(`${tag}no ${path} to copy back`);
        continue;
      }
      mkdirSync(dirname(join(into, path)), { recursive: true });
      must("rsync", ["-a", join(treeOf(shard), path), dirname(join(into, path))]);
    }
    drop(shard);
  }
  if (count > 1 && options.back.length > 0) merge(shardDirsIn(work, "shard", count), root);
  if (options.out !== undefined) merge(shardDirsIn(work, "out", count), options.out);
  const code = codes.find((value) => value !== 0) ?? 0;
  say(`done in ${seconds()} s on this machine; exit ${code}`);
  return process.exit(code);
};

const keepFinished = (work: string, shards: ReadonlyArray<number>, folder?: string) => {
  const folders = shards
    .flatMap((shard) => [`shard-${shard}`, `out-${shard}`])
    .filter((folder) => existsSync(join(work, folder)));
  if (folders.length === 0) return;
  try {
    const into = folder ?? mkdtempSync(join(tmpdir(), "remote-finished-"));
    for (const folder of folders)
      cpSync(join(work, folder), join(into, folder), { recursive: true, verbatimSymlinks: true });
    say(`the shards that had passed before the stop left their files in ${into}`);
  } catch (error) {
    say(`the files of the shards that had passed could not be kept: ${String(error)}`);
  }
};

const shardDirsIn = (work: string, name: string, count: number) =>
  Array.from({ length: count }, (_, index) => join(work, `${name}-${index + 1}`));

const handOver = async (options: Options, handover: Handover): Promise<never> => {
  const notes = process.env.REMOTE_HANDOVER;
  if (notes === undefined) return runHere(options, handover);
  const patch = handover.patch === undefined ? undefined : join(notes, "patch");
  if (handover.patch !== undefined) copyFileSync(handover.patch, join(notes, "patch"));
  writeFileSync(join(notes, "handover.json"), JSON.stringify({ ...handover, patch }));
  return process.exit(notRunStatus);
};

const publish = (
  options: Options,
  work: string,
  count: number,
  to: { readonly back: string; readonly out: string | undefined },
) => {
  const copy = (from: string, into: string) => {
    mkdirSync(into, { recursive: true });
    const got = spawnSync("rsync", ["-a", from, into], { encoding: "utf8" });
    if (got.status !== 0) throw new Error(got.error?.message ?? got.stderr);
  };
  try {
    if (count > 1) {
      if (options.back.length > 0) merge(shardDirsIn(work, "shard", count), to.back);
      if (to.out !== undefined) merge(shardDirsIn(work, "out", count), to.out);
      return true;
    }
    for (const path of options.back) {
      const from = join(work, "shard-1", path);
      if (lstatSync(from, { throwIfNoEntry: false }) !== undefined)
        copy(from, dirname(join(to.back, path)));
    }
    if (to.out !== undefined && existsSync(join(work, "out-1")))
      copy(`${join(work, "out-1")}/`, to.out);
    return true;
  } catch (error) {
    say(`INCOMPLETE: the results could not be put in their place: ${String(error)}`);
    return false;
  }
};

const runCommand = async (options: Options) => {
  if (options.command.length === 0) fail(usage);
  if (!(options.size in rates)) fail("--size must be small, default, large or xlarge");
  if (!Number.isInteger(options.shards) || options.shards < 0 || options.shards > 16)
    fail("--shards must be 0-16");
  if (!(options.maxMinutes > 0 && options.maxMinutes <= longestRunMs / 60_000))
    fail("--max-minutes must be in (0, 360]");
  for (const pair of options.env)
    if (!/^[A-Za-z_][A-Za-z0-9_]*=/u.test(pair)) fail(`--env ${pair}: use NAME=VALUE`);
  for (const path of options.back)
    if (!staysInside(path)) fail(`--back ${path}: use a path inside the checkout, not .git`);
  const count = Math.max(1, options.shards);
  if (options.network)
    say(
      "--allow-network: the command runs with the machine's network; results are not what a no-network runner gets",
    );
  const { work, staged } = stagedFor(options);
  makeKey(work);
  const env = options.env.some((pair) => pair.startsWith("LAB_SEED="))
    ? options.env
    : [...options.env, `LAB_SEED=${randomInt(2 ** 31)}`];
  const handover = (why: string): Handover => ({
    why,
    commit: staged.commit,
    patch: staged.patch,
    env,
  });
  const { reading, refused } = await beforeRenting(count);
  if (refused !== undefined) return handOver(options, handover(refused));

  const halt = new AbortController();
  const { signal } = halt;
  let interrupted = false;
  onSignals((name) => {
    interrupted = true;
    say(`${name}: deleting the machines`);
    halt.abort(new Interrupted(name));
  });
  const unwatch = watchBalance(halt, reading);
  void sweep().catch((error: unknown) => say(`sweep: ${String(error)}`));
  const stamp = new Date().toISOString().replace(/[-:]/gu, "").slice(0, 15).replace("T", "-");
  const who = checkoutName(basename(staged.root));
  const deadline = Date.now() + options.maxMinutes * 60_000;
  say(
    `${staged.commit.slice(0, 10)} on ${count} x ${options.size} ($${rates[options.size]}/h each), at most ${options.maxMinutes} min`,
  );
  const codes = new Map<number, number>();
  const lost = new Set<number>();
  const noLog = new Set<number>();
  const alone = watchStarter(work, deadline, halt);
  const orphaned = () => alone.standing().kind !== "started";
  const placeFor = (name: string, usual: string) =>
    keepsOwnFolder(alone.standing()) ? join(alone.folder, name) : usual;
  const runShard = async (shard: number) => {
    const tag = count > 1 ? `[s${shard}] ` : "";
    const name = `${prefix}run-${who}-${stamp}-${randomBytes(2).toString("hex")}${count > 1 ? `-s${shard}` : ""}`;
    const t0 = Date.now();
    let id: string | undefined;
    let job: Machine | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    try {
      id = await rent(
        name,
        {
          from: baseSnapshot,
          type: options.size,
          ttlSeconds: idleSeconds,
          noEnv: true,
          snapshots: false,
          labels: { [label]: "run", checkout: who },
        },
        signal,
      );
      await ready(id, signal);
      const machine = await connect(id, name, work, signal);
      const readyAt = seconds(t0);
      heartbeat = setInterval(() => {
        const ttl = Math.max(60, Math.min(idleSeconds, Math.floor((deadline - Date.now()) / 1000)));
        void request("PATCH", `/sandboxes/${machine.id}`, { ttlSeconds: ttl }).catch(
          (error: unknown) => say(`${tag}heartbeat: ${String(error)}`),
        );
      }, heartbeatMs);
      const sent = await upload(machine, staged, work, signal);
      const t1 = Date.now();
      const checkout = await remote(
        machine,
        `bash /tmp/xn/vm.sh checkout ${staged.tree} ${staged.commit} ${shellQuote(staged.branch)} && bash /tmp/xn/vm.sh prepare`,
        tag,
        signal,
      );
      signal.throwIfAborted();
      if (checkout.status !== 0)
        throw new Error(`${name}: the checkout or install failed (exit ${checkout.status})`);
      say(
        `${tag}${name}: ready ${readyAt} s, sent ${sent.bytes} bytes in ${sent.seconds.toFixed(1)} s, checkout and install ${seconds(t1)} s; running`,
      );
      const command = ["env", ...env, ...wordsOf(options, shard, count)].map(shellQuote).join(" ");
      job = machine;
      const pid = (
        await remote(
          machine,
          `REMOTE_NETWORK=${options.network ? "allowed" : "none"} bash /tmp/xn/vm.sh start ${shard} ${count} -- ${command}`,
        )
      ).stdout.trim();
      if (!/^\d+$/u.test(pid)) throw new Error(`${name}: the job did not start`);
      const runAt = Date.now();
      const code = await follow(
        machine,
        pid,
        tag,
        () => say(`${tag}first output ${seconds()} s after the command`),
        signal,
      );
      codes.set(shard, code);
      say(`${tag}${name}: exit ${code} after ${seconds(runAt)} s`);
      const log = await copyLog(machine, join(work, `job-${shard}.log`));
      if (log.status !== 0) say(`${tag}could not copy the log: ${log.stderr}`);
      const complete = await collect(
        machine,
        options,
        join(work, `shard-${shard}`),
        options.out === undefined ? undefined : join(work, `out-${shard}`),
        tag,
      );
      if (!complete) lost.add(shard);
      if (log.status !== 0) noLog.add(shard);
    } catch (error) {
      halt.abort(error);
      if (codes.has(shard)) lost.add(shard);
      await alone.settle();
      if (
        job !== undefined &&
        !codes.has(shard) &&
        (signal.reason instanceof OutOfTime || signal.reason instanceof Unwanted)
      )
        await saveStopped(
          job,
          options,
          orphaned() ? join(alone.folder, `stopped-${shard}`) : undefined,
        );
      throw error;
    } finally {
      clearInterval(heartbeat);
      if (id !== undefined) await giveBack(id, name, t0);
    }
  };
  await Promise.allSettled(Array.from({ length: count }, (_, index) => runShard(index + 1)));
  unwatch();
  await alone.settle();
  alone.end();
  const finish = (code: number): never => {
    if (!orphaned()) return process.exit(code);
    let status = code;
    const save = (action: () => void) => {
      try {
        action();
      } catch (error) {
        status ||= 1;
        say(`INCOMPLETE: not everything this run wrote could be saved: ${String(error)}`);
      }
    };
    save(() => {
      mkdirSync(alone.folder, { recursive: true, mode: 0o700 });
      for (const shard of codes.keys())
        if (!noLog.has(shard))
          copyFileSync(join(work, `job-${shard}.log`), join(alone.folder, `job-${shard}.log`));
    });
    save(() => writeFileSync(join(alone.folder, "exit"), `${status}\n`));
    say(`exit ${status}; the logs of this run are in ${alone.folder}`);
    return process.exit(status);
  };
  if (interrupted) return finish(130);
  if (orphaned()) for (const shard of noLog) lost.add(shard);
  if (lost.size > 0)
    say(
      `INCOMPLETE: not every result of ${count > 1 ? `shard ${[...lost].join(", ")}` : "this run"} could be copied back, so it doesn't count as passed`,
    );
  const failed = [...codes.values()].find((value) => value !== 0);
  const code = failed ?? (lost.size > 0 ? 1 : 0);
  const { reason } = signal;
  const outOfTime = reason instanceof OutOfTime;
  const stopped =
    codes.size < count || (signal.aborted && !outOfTime && !(reason instanceof Unwanted));
  if (stopped && orphaned()) keepFinished(work, [...codes.keys()], join(alone.folder, "finished"));
  if (stopped && !outOfTime) {
    say(String(reason instanceof Error ? reason.message : reason));
    return finish(1);
  }
  if (stopped && code === 0) {
    if (orphaned()) {
      say(`${reason.message}, and nobody waits for this run, so it doesn't start again elsewhere`);
      return finish(notRunStatus);
    }
    keepFinished(work, [...codes.keys()]);
    return handOver(options, handover(reason.message));
  }
  const published = publish(options, work, count, {
    back: placeFor("back", staged.root),
    out: options.out === undefined ? undefined : placeFor("out", options.out),
  });
  if (!published)
    keepFinished(work, [...codes.keys()], orphaned() ? join(alone.folder, "finished") : undefined);
  if (stopped)
    say(
      `${reason.message}, and ${count - codes.size} of ${count} shards did not finish. The failure of the others is a result and stands`,
    );
  const status = published || code !== 0 ? code : 1;
  say(`done in ${seconds()} s; exit ${status}`);
  return finish(status);
};

const baseOptions: Options = {
  command: [],
  back: [],
  env: [],
  patch: false,
  network: false,
  out: undefined,
  size: "large",
  shards: 0,
  maxMinutes: 60,
};

const buildBase = async () => {
  const { work, staged } = stagedFor(baseOptions);
  makeKey(work);
  const name = `${prefix}base-build-${Date.now().toString(36)}`;
  const t0 = Date.now();
  const halt = new AbortController();
  const { signal } = halt;
  const { reading, refused } = await beforeRenting(1);
  if (refused !== undefined) fail(`${refused}, so ${baseSnapshot} is not rebuilt`, notRunStatus);
  const unwatch = watchBalance(halt, reading);
  onSignals((name) => halt.abort(new Interrupted(name)));
  let id: string | undefined;
  try {
    id = await rent(
      name,
      { type: "large", ttlSeconds: 3600, noEnv: true, labels: { [label]: "base" } },
      signal,
    );
    await ready(id, signal);
    const machine = await connect(id, name, work, signal);
    await upload(machine, staged, work, signal);
    const built = await remote(machine, "bash /tmp/xn/vm.sh base", "", signal);
    signal.throwIfAborted();
    if (built.status !== 0) throw new Error(`the base setup failed (exit ${built.status})`);
    say(`set up in ${seconds(t0)} s; saving ${baseSnapshot}`);
    await request("POST", "/saved-snapshots", { sandboxId: id, name: baseSnapshot });
    for (let wait = 0; wait < 1800; wait += 5) {
      signal.throwIfAborted();
      const snapshot = (await request("GET", `/saved-snapshots/${baseSnapshot}`))
        .snapshot as Record<string, unknown>;
      if (String(snapshot.status) === "ready") {
        say(`${baseSnapshot} ready after ${seconds(t0)} s`);
        break;
      }
      if (String(snapshot.status) === "failed") throw new Error(`saving ${baseSnapshot} failed`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  } finally {
    unwatch();
    if (id !== undefined) await giveBack(id, name, t0);
  }
};

const status = async () => {
  const list = await request("GET", `/sandboxes?limit=200&namePrefix=${prefix}&include=cost`);
  const vms = ((list.sandboxes ?? []) as Array<Record<string, unknown>>).filter(
    (vm) => (vm.labels as Record<string, string> | undefined)?.[label] !== undefined,
  );
  for (const vm of vms)
    process.stdout.write(
      `${String(vm.name)}\t${String(vm.id)}\t${String(vm.type)}\t${String(vm.state)}\t$${Number((vm.cost as Record<string, unknown> | undefined)?.dollars ?? 0).toFixed(4)}\n`,
    );
  if (vms.length === 0) process.stdout.write("no machines of this repository\n");
  const snapshot = await request("GET", `/saved-snapshots/${baseSnapshot}`).catch(() => undefined);
  const saved = snapshot?.snapshot as Record<string, unknown> | undefined;
  process.stdout.write(
    saved
      ? `base: ${baseSnapshot} ${String(saved.status)}, from ${String(saved.sourceSandboxId ?? "?")} (${String(saved.type ?? "?")}); first saved ${String(saved.createdAt ?? "?")}\n`
      : `base: no ${baseSnapshot}; bun run remote base builds it\n`,
  );
  const limits = await request("GET", "/limits");
  const included = limits.planIncluded as Record<string, unknown> | undefined;
  process.stdout.write(
    `account: ${String(limits.sandboxPlanKey)}; included VM-hours left ${String(included?.vmHoursRemaining ?? "?")} (default size) until ${String(included?.periodEnd ?? "?")}; running ${String(limits.activeSandboxes)}\n`,
  );
};

const gc = async () => {
  const { deleted, left } = sweepOf(await machinesOf(prefix));
  for (const vm of deleted)
    if (await remove(vm.id))
      process.stdout.write(`deleted ${vm.name} (${vm.state}): it had stopped\n`);
  for (const { machine, why } of left) process.stdout.write(`left ${machine.name}: ${why}\n`);
  if (deleted.length + left.length === 0) process.stdout.write("no machines of this repository\n");
};

const deleteOne = async (id: string | undefined) => {
  if (id === undefined || id === "")
    fail("Usage: bun run remote delete <machine id>, the id bun run remote status lists");
  const checkout = checkoutName(basename(must("git", ["rev-parse", "--show-toplevel"]).trim()));
  const decision = deletionOf(await machinesOf(prefix), id, checkout);
  if (decision.kind === "refuse") fail(`bun run remote delete: ${decision.why}`);
  if (!(await remove(decision.machine.id))) process.exit(1);
  process.stdout.write(`deleted ${decision.machine.name} (${decision.machine.state})\n`);
};

const main = async () => {
  const argv = process.argv.slice(2);
  if (argv[0] === "upload-check") return uploadCheck();
  if (argv[0] === "keep") return keep(argv[1]);
  if (key === undefined || key === "") {
    const sends = !["status", "gc", "delete"].includes(argv[0] ?? "");
    const staged = sends
      ? { REMOTE_STAGED: stageAhead(argv[0] === "base" ? baseOptions : parse(argv)) }
      : {};
    const notes = mkdtempSync(join(tmpdir(), "remote-handover-"));
    process.on("exit", () => rmSync(notes, { recursive: true, force: true }));
    const child = spawnSync(
      "agent-vault",
      [
        "run",
        "--env",
        "BOAT_API_KEY=op://Agents/boat.dev API/credential",
        "--",
        process.execPath,
        fileURLToPath(import.meta.url),
        ...argv,
      ],
      { stdio: "inherit", env: { ...process.env, REMOTE_HANDOVER: notes, ...staged } },
    );
    const left = join(notes, "handover.json");
    if (existsSync(left))
      return runHere(parse(argv), JSON.parse(readFileSync(left, "utf8")) as Handover);
    if (child.error)
      fail(`agent-vault: ${child.error.message} (the boat.dev key comes from the Agents vault)`, 1);
    process.exit(child.status ?? 1);
  }
  if (!existsSync(vmScript) || !statSync(vmScript).isFile()) fail(`missing ${vmScript}`, 1);
  const [first] = argv;
  if (first === "base") return buildBase();
  if (first === "status") return status();
  if (first === "gc") return gc();
  if (first === "delete") return deleteOne(argv[1]);
  return runCommand(parse(argv));
};

await main().catch((error: unknown) =>
  fail(
    error instanceof Error ? error.message : String(error),
    error instanceof OutOfTime ? notRunStatus : error instanceof Interrupted ? 130 : 1,
  ),
);
