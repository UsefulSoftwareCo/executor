import { spawn, spawnSync, type SpawnSyncOptions } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkoutName,
  deletionOf,
  sweepOf,
  type RemoteMachine,
} from "../ci/src/implementation/remote-machines.ts";

const api = "https://boat.dev/api/v1";
const baseSnapshot = "executor-next-base";
const prefix = "xn-";
const label = "executor-next";
const rates: Record<string, number> = { small: 0.018, default: 0.036, large: 0.072, xlarge: 0.2 };
const idleSeconds = 600;
const heartbeatMs = 120_000;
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

const say = (line: string) => process.stderr.write(`remote: ${line}\n`);
const fail = (line: string, code = 2): never => {
  say(line);
  process.exit(code);
};
const started = Date.now();
const seconds = (from = started) => ((Date.now() - from) / 1000).toFixed(1);

const usage = `Usage:
  bun run remote [--patch] [--back PATH]... [--out DIR] [--env NAME=VALUE]... [--allow-network]
                 [--size large|xlarge|default] [--shards N] [--max-minutes M] -- COMMAND...
  bun run remote base       rebuild the saved snapshot ${baseSnapshot}
  bun run remote status     this repository's machines, the base and this month's spend
  bun run remote gc         delete this repository's machines that have stopped; never one that is up
  bun run remote delete ID  delete one machine that is up, only if this checkout started it

Sends the current commit (git archive) and, with --patch, the uncommitted changes as a patch, to a
fresh boat.dev machine; runs COMMAND there with no network but loopback and its own containers;
streams its output; copies each --back PATH into this checkout; deletes the machine; exits with
COMMAND's status. --shards N runs COMMAND on N machines with {shard} and {shards} in its arguments
replaced by 1..N and N (bun run test --shard={shard}/{shards}), and merges the --back paths.
--out DIR copies the machine's $REMOTE_OUT, a directory outside the checkout for results that
must not live in a git work tree (journey evidence), into DIR here.
--allow-network runs COMMAND with the machine's network instead: for diagnosing a suite that needs
it, never for a verdict.`;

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
    else if (arg === "--back") back.push(value(arg).replace(/\/+$/u, ""));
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

const request = async (
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  for (let attempt = 1; ; attempt += 1) {
    const response = await fetch(`${api}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(120_000),
    }).catch((error: unknown) => ({ status: 0, error }));
    if ("error" in response) {
      if (attempt < 5) continue;
      return fail(`boat API ${method} ${path}: ${String(response.error)}`, 1);
    }
    const text = await response.text();
    const json = (text === "" ? {} : JSON.parse(text)) as Record<string, unknown>;
    if (response.ok) return json;
    const retry = response.status >= 500 || response.status === 429;
    if (retry && attempt < 5 && (method === "GET" || headers["Idempotency-Key"] !== undefined)) {
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
      continue;
    }
    const error = (json.error ?? json) as Record<string, unknown>;
    throw new Error(
      `boat API ${method} ${path}: HTTP ${response.status} ${String(error.code ?? "")} ${String(error.message ?? "")}`,
    );
  }
};

const sandbox = async (id: string) => {
  const answer = await request("GET", `/sandboxes/${id}`);
  return answer.sandbox as Record<string, unknown>;
};

const ready = async (id: string) => {
  for (let wait = 0; wait < 600; wait += 2) {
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
      say(
        `could not delete ${id}: ${String(error)}; it stops by itself within ten minutes once nothing uses it, and bun run remote gc deletes it then`,
      );
      return false;
    },
  );

const cost = async (id: string, since: number) => {
  const usage = await request(
    "GET",
    `/sandboxes/${id}/usage?since=${Math.floor(since / 1000)}`,
  ).catch(() => ({}));
  return Number((usage as Record<string, unknown>).dollars ?? Number.NaN);
};

const connect = async (id: string, name: string, work: string): Promise<Machine> => {
  const keyFile = join(work, "key");
  if (!existsSync(keyFile))
    must("ssh-keygen", [
      "-q",
      "-t",
      "ed25519",
      "-N",
      "",
      "-C",
      "executor-next remote",
      "-f",
      keyFile,
    ]);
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
    if ((await exec("ssh", [...ssh, target, "true"])).status === 0)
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

const exec = (command: string, args: ReadonlyArray<string>, tag?: string) =>
  new Promise<Exit>((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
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

const remote = (machine: Machine, command: string, tag?: string) =>
  exec("ssh", [...machine.ssh, machine.target, command], tag);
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
  return { root, commit, tree, branch, rules, patch: join(work, "patch") };
};

const upload = async (machine: Machine, staged: Staged, work: string) => {
  const t0 = Date.now();
  const mk = await remote(machine, "rm -rf /tmp/xn && mkdir -p /tmp/xn/run");
  if (mk.status !== 0) throw new Error(`could not make /tmp/xn on ${machine.name}`);
  const sent = await exec("rsync", [
    "-az",
    "--stats",
    ...rsyncShell(machine),
    ...staged.rules,
    `${join(work, "run")}/`,
    `${machine.target}:/tmp/xn/run/`,
  ]);
  if (sent.status !== 0) throw new Error(`rsync to ${machine.name} failed: ${sent.stderr}`);
  const extras = [vmScript, join(work, "commit"), ...(staged.patch ? [staged.patch] : [])];
  const more = await exec("rsync", [
    "-a",
    ...rsyncShell(machine),
    ...extras,
    `${machine.target}:/tmp/xn/`,
  ]);
  if (more.status !== 0)
    throw new Error(`rsync of the job files to ${machine.name} failed: ${more.stderr}`);
  const bytes = /Total transferred file size: ([\d,]+)/u.exec(String(sent.stdout))?.[1] ?? "?";
  return { seconds: (Date.now() - t0) / 1000, bytes };
};

const follow = async (machine: Machine, pid: string, tag: string, onFirst: () => void) => {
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

const fetchBack = async (machine: Machine, paths: ReadonlyArray<string>, into: string) => {
  for (const path of paths) {
    const exists = await remote(machine, `test -e /tmp/xn/run/${shellQuote(path)}`);
    if (exists.status !== 0) {
      say(`${machine.name}: no ${path} to copy back`);
      continue;
    }
    mkdirSync(dirname(join(into, path)), { recursive: true });
    const got = await exec("rsync", [
      "-az",
      ...rsyncShell(machine),
      `${machine.target}:/tmp/xn/run/${path}`,
      dirname(join(into, path)),
    ]);
    if (got.status !== 0) say(`${machine.name}: could not copy back ${path}: ${got.stderr}`);
  }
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

const runCommand = async (options: Options) => {
  if (options.command.length === 0) fail(usage);
  if (!(options.size in rates)) fail("--size must be small, default, large or xlarge");
  if (!Number.isInteger(options.shards) || options.shards < 0 || options.shards > 16)
    fail("--shards must be 0-16");
  if (!(options.maxMinutes > 0 && options.maxMinutes <= 360))
    fail("--max-minutes must be in (0, 360]");
  for (const pair of options.env)
    if (!/^[A-Za-z_][A-Za-z0-9_]*=/u.test(pair)) fail(`--env ${pair}: use NAME=VALUE`);
  for (const path of options.back)
    if (path.startsWith("/") || path.split("/").includes(".."))
      fail(`--back ${path}: use a path inside the checkout`);
  const count = Math.max(1, options.shards);
  if (options.network)
    say(
      "--allow-network: the command runs with the machine's network; results are not what a no-network runner gets",
    );
  const work = mkdtempSync("/tmp/xnr-");
  chmodSync(work, 0o700);
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  const machines: Array<{ id: string; name: string; since: number }> = [];
  let cleaning: Promise<void> | undefined;
  const cleanup = () =>
    (cleaning ??= (async () => {
      await Promise.all(
        machines.map(async (vm) => {
          const dollars = await cost(vm.id, vm.since);
          await remove(vm.id);
          say(`deleted ${vm.name}${Number.isNaN(dollars) ? "" : ` ($${dollars.toFixed(4)})`}`);
        }),
      );
      rmSync(work, { recursive: true, force: true });
    })());
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(signal, () => {
      say(`${signal}: deleting the machines`);
      void cleanup().then(() => process.exit(130));
    });
  try {
    const staged = stage(options, work);
    const seed =
      options.env.find((pair) => pair.startsWith("LAB_SEED=")) ?? `LAB_SEED=${randomInt(2 ** 31)}`;
    const env =
      count > 1 && !options.env.some((pair) => pair.startsWith("LAB_SEED="))
        ? [...options.env, seed]
        : options.env;
    void sweep().catch((error: unknown) => say(`sweep: ${String(error)}`));
    const stamp = new Date().toISOString().replace(/[-:]/gu, "").slice(0, 15).replace("T", "-");
    const who = checkoutName(basename(staged.root));
    const deadline = Date.now() + options.maxMinutes * 60_000;
    say(
      `${staged.commit.slice(0, 10)} on ${count} x ${options.size} ($${rates[options.size]}/h each), at most ${options.maxMinutes} min`,
    );
    const codes = await Promise.all(
      Array.from({ length: count }, async (_, index) => {
        const shard = index + 1;
        const tag = count > 1 ? `[s${shard}] ` : "";
        const name = `${prefix}run-${who}-${stamp}-${randomBytes(2).toString("hex")}${count > 1 ? `-s${shard}` : ""}`;
        const t0 = Date.now();
        const created = await request(
          "POST",
          "/sandboxes",
          {
            from: baseSnapshot,
            type: options.size,
            name,
            ttlSeconds: idleSeconds,
            noEnv: true,
            snapshots: false,
            labels: { [label]: "run", checkout: who },
          },
          { "Idempotency-Key": randomBytes(16).toString("hex") },
        );
        const id = String((created.sandbox as Record<string, unknown>).id);
        machines.push({ id, name, since: t0 });
        await ready(id);
        const machine = await connect(id, name, work);
        const readyAt = seconds(t0);
        const heartbeat = setInterval(() => {
          const ttl = Math.max(
            60,
            Math.min(idleSeconds, Math.floor((deadline - Date.now()) / 1000)),
          );
          void request("PATCH", `/sandboxes/${id}`, { ttlSeconds: ttl }).catch((error: unknown) =>
            say(`${tag}heartbeat: ${String(error)}`),
          );
        }, heartbeatMs);
        try {
          const sent = await upload(machine, staged, work);
          const t1 = Date.now();
          const checkout = await remote(
            machine,
            `bash /tmp/xn/vm.sh checkout ${staged.tree} ${staged.commit} ${shellQuote(staged.branch)} && bash /tmp/xn/vm.sh prepare`,
            tag,
          );
          if (checkout.status !== 0)
            throw new Error(`${name}: the checkout or install failed (exit ${checkout.status})`);
          say(
            `${tag}${name}: ready ${readyAt} s, sent ${sent.bytes} bytes in ${sent.seconds.toFixed(1)} s, checkout and install ${seconds(t1)} s; running`,
          );
          const words = options.command.map((word) =>
            word.replaceAll("{shard}", String(shard)).replaceAll("{shards}", String(count)),
          );
          const command = ["env", ...env, ...words].map(shellQuote).join(" ");
          const pid = (
            await remote(
              machine,
              `REMOTE_NETWORK=${options.network ? "allowed" : "none"} bash /tmp/xn/vm.sh start ${shard} ${count} -- ${command}`,
            )
          ).stdout.trim();
          if (!/^\d+$/u.test(pid)) throw new Error(`${name}: the job did not start`);
          const runAt = Date.now();
          const code = await follow(machine, pid, tag, () =>
            say(`${tag}first output ${seconds()} s after the command`),
          );
          say(`${tag}${name}: exit ${code} after ${seconds(runAt)} s`);
          await fetchBack(
            machine,
            options.back,
            count > 1 ? join(work, `shard-${shard}`) : staged.root,
          );
          if (options.out !== undefined) {
            const into = count > 1 ? join(work, `out-${shard}`) : options.out;
            mkdirSync(into, { recursive: true });
            const copyAt = Date.now();
            const got = await exec("rsync", [
              "-az",
              "--stats",
              ...rsyncShell(machine),
              `${machine.target}:/tmp/xn/out/`,
              `${into}/`,
            ]);
            if (got.status !== 0) say(`${tag}could not copy back $REMOTE_OUT: ${got.stderr}`);
            else
              say(
                `${tag}copied $REMOTE_OUT (${/Total file size: ([\d,]+)/u.exec(got.stdout)?.[1] ?? "?"} bytes) in ${seconds(copyAt)} s`,
              );
          }
          return code;
        } finally {
          clearInterval(heartbeat);
        }
      }),
    );
    if (count > 1 && options.back.length > 0)
      merge(
        Array.from({ length: count }, (_, index) => join(work, `shard-${index + 1}`)),
        staged.root,
      );
    if (count > 1 && options.out !== undefined)
      merge(
        Array.from({ length: count }, (_, index) => join(work, `out-${index + 1}`)),
        options.out,
      );
    const code = codes.find((value) => value !== 0) ?? 0;
    await cleanup();
    say(`done in ${seconds()} s; exit ${code}`);
    process.exit(code);
  } catch (error) {
    say(String(error instanceof Error ? error.message : error));
    await cleanup();
    process.exit(1);
  }
};

const buildBase = async () => {
  const work = mkdtempSync("/tmp/xnr-");
  chmodSync(work, 0o700);
  process.on("exit", () => rmSync(work, { recursive: true, force: true }));
  const staged = stage(
    {
      command: [],
      back: [],
      env: [],
      patch: false,
      network: false,
      out: undefined,
      size: "large",
      shards: 0,
      maxMinutes: 60,
    },
    work,
  );
  const name = `${prefix}base-build-${Date.now().toString(36)}`;
  const t0 = Date.now();
  const created = await request(
    "POST",
    "/sandboxes",
    { type: "large", name, ttlSeconds: 3600, noEnv: true, labels: { [label]: "base" } },
    { "Idempotency-Key": randomBytes(16).toString("hex") },
  );
  const id = String((created.sandbox as Record<string, unknown>).id);
  try {
    await ready(id);
    const machine = await connect(id, name, work);
    await upload(machine, staged, work);
    const built = await remote(machine, "bash /tmp/xn/vm.sh base", "");
    if (built.status !== 0) throw new Error(`the base setup failed (exit ${built.status})`);
    say(`set up in ${seconds(t0)} s; saving ${baseSnapshot}`);
    await request("POST", "/saved-snapshots", { sandboxId: id, name: baseSnapshot });
    for (let wait = 0; wait < 1800; wait += 5) {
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
    const dollars = await cost(id, t0);
    await remove(id);
    say(`deleted ${name} ($${dollars.toFixed(4)})`);
    rmSync(work, { recursive: true, force: true });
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
  if (key === undefined || key === "") {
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
      { stdio: "inherit" },
    );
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

await main();
