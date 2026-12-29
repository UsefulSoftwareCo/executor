/**
 * Publishes packed packages to npm without trusting that a package can be
 * installed the moment npm accepts it.
 *
 * - A package is published once every package it depends on can be installed.
 * - Everything goes out under STAGED_TAG first. `latest` moves only when every
 *   package can be installed, dependencies first.
 * - With `directly`, each package becomes `latest` as it is published. CI may do
 *   that without a person, but may not move the tag of a published version.
 * - After npm accepts a version, the registry is polled for `visibleWithinMs`
 *   before the version counts as missing. It is never published twice.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

export const STAGED_TAG = "staged";

export type ReleasePackage = {
  readonly name: string;
  readonly version: string;
  /** The dist-tag users install from: `latest`, or `beta` for prereleases. */
  readonly channel: string;
  /** Absolute path. Not needed to move tags. */
  readonly tarball?: string;
  /** Names of the packages in the same release that this one depends on. */
  readonly dependsOn: ReadonlyArray<string>;
};

export type ReleaseOptions = {
  readonly registry: string;
  readonly provenance: boolean;
  /**
   * An earlier attempt may have published some packages. Wait for missing ones
   * before publishing them: npm may have accepted them already.
   */
  readonly resumed: boolean;
  /** Publish under the package's own channel instead of STAGED_TAG. */
  readonly directly?: boolean;
  /** Let npm ask the person at the terminal for its second factor when moving tags. */
  readonly interactive?: boolean;
  readonly visibleWithinMs?: number;
  readonly pollEveryMs?: number;
  readonly env?: NodeJS.ProcessEnv;
  readonly log?: (line: string) => void;
};

type Manifest = {
  readonly dependencies?: Record<string, string>;
  readonly dist: { readonly tarball: string; readonly integrity?: string };
};
type Packument = {
  readonly "dist-tags": Record<string, string>;
  readonly versions: Record<string, Manifest>;
};

const PUBLISH_CONCURRENCY = 4;
const REQUEST_TIMEOUT_MS = 30_000;

/** npm refused these outright, so nothing was published. */
const REFUSED = /\b(E400|E401|E402|E403|E404|E422|ENEEDAUTH|EOTP|EUSAGE|EBADSEMVER|ENOENT)\b/;
/** npm already holds this version, visible or not. */
const ALREADY_ACCEPTED = /EPUBLISHCONFLICT|E409|cannot publish over|previously published/i;

const id = (pkg: ReleasePackage) => `${pkg.name}@${pkg.version}`;

/** Groups packages so each group depends only on earlier ones. */
export const releaseOrder = (
  packages: ReadonlyArray<ReleasePackage>,
): ReadonlyArray<ReadonlyArray<ReleasePackage>> => {
  const names = new Set(packages.map((pkg) => pkg.name));
  const done = new Set<string>();
  const groups: ReleasePackage[][] = [];
  while (done.size < packages.length) {
    const group = packages.filter(
      (pkg) =>
        !done.has(pkg.name) && pkg.dependsOn.every((name) => done.has(name) || !names.has(name)),
    );
    if (group.length === 0) throw new Error("The packages depend on each other in a cycle");
    for (const pkg of group) done.add(pkg.name);
    groups.push(group);
  }
  return groups;
};

const isOlder = (a: string, b: string): boolean => {
  const parts = (version: string) => version.split("-")[0]!.split(".").map(Number);
  const [left, right] = [parts(a), parts(b)];
  const at = left.findIndex((part, index) => part !== right[index]);
  return at !== -1 && left[at]! < right[at]!;
};

const settleAll = async <A>(
  items: ReadonlyArray<A>,
  run: (item: A) => Promise<void>,
): Promise<void> => {
  const queue = [...items];
  const failures: string[] = [];
  await Promise.all(
    Array.from({ length: Math.min(PUBLISH_CONCURRENCY, queue.length) }, async () => {
      for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
        try {
          await run(next);
        } catch (error) {
          failures.push(error instanceof Error ? error.message : String(error));
        }
      }
    }),
  );
  if (failures.length > 0) throw new Error(failures.join("\n"));
};

const makeClient = (options: ReleaseOptions) => {
  const registry = options.registry.replace(/\/+$/, "");
  const visibleWithinMs = options.visibleWithinMs ?? 20 * 60_000;
  const pollEveryMs = options.pollEveryMs ?? 10_000;
  const log = options.log ?? ((line: string) => console.log(line));

  const get = (url: string, init?: RequestInit) =>
    fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });

  /** The same document `npm install` reads. */
  const packument = async (name: string): Promise<Packument | undefined> => {
    const response = await get(`${registry}/${name.replace("/", "%2f")}`, {
      headers: { accept: "application/vnd.npm.install-v1+json" },
    });
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(`${name}: the registry answered ${response.status}`);
    return (await response.json()) as Packument;
  };

  /** The published manifest, once both it and its tarball can be fetched. */
  const installable = async (pkg: ReleasePackage): Promise<Manifest | undefined> => {
    const manifest = (await packument(pkg.name))?.versions[pkg.version];
    if (!manifest) return undefined;
    const tarball = await get(manifest.dist.tarball, { method: "HEAD" });
    return tarball.ok ? manifest : undefined;
  };

  /** Polls until `check` returns a value. A failed request counts as "not yet". */
  const poll = async <A>(check: () => Promise<A | undefined>): Promise<A | undefined> => {
    const deadline = Date.now() + visibleWithinMs;
    for (;;) {
      const found = await check().catch(() => undefined);
      if (found !== undefined) return found;
      if (Date.now() + pollEveryMs > deadline) return undefined;
      await new Promise((done) => setTimeout(done, pollEveryMs));
    }
  };

  const npm = (args: ReadonlyArray<string>) =>
    new Promise<{ readonly ok: boolean; readonly output: string }>((done) => {
      execFile(
        "npm",
        [...args, "--registry", `${registry}/`],
        { env: { ...process.env, ...options.env }, maxBuffer: 32 * 1024 * 1024 },
        (error, stdout, stderr) => done({ ok: error === null, output: `${stdout}${stderr}` }),
      );
    });

  const npmAtTerminal = (args: ReadonlyArray<string>) =>
    new Promise<{ readonly ok: boolean; readonly output: string }>((done) => {
      spawn("npm", [...args, "--registry", `${registry}/`], {
        env: { ...process.env, ...options.env },
        stdio: "inherit",
      })
        .on("error", (error) => done({ ok: false, output: error.message }))
        .on("close", (code) => done({ ok: code === 0, output: "" }));
    });

  return { packument, installable, poll, npm, npmAtTerminal, log, visibleWithinMs };
};

type Client = ReturnType<typeof makeClient>;

const waitUntilInstallable = async (client: Client, pkg: ReleasePackage): Promise<Manifest> => {
  const manifest = await client.poll(() => client.installable(pkg));
  if (manifest) return manifest;
  throw new Error(
    `${id(pkg)} can't be installed ${Math.round(client.visibleWithinMs / 60_000)} minutes after it was sent to npm. ` +
      "npm may have accepted it, so don't publish this version again by hand. Rerun this job later.",
  );
};

const publishOne = async (client: Client, pkg: ReleasePackage, options: ReleaseOptions) => {
  // A registry error here stops the package: only a clear "no such version" may lead to a publish.
  const existing = await client.installable(pkg);
  if (existing) {
    client.log(`[skip] ${id(pkg)} is already on npm`);
    return;
  }
  const listed = (await client.packument(pkg.name))?.versions[pkg.version] !== undefined;
  if (listed) {
    await waitUntilInstallable(client, pkg);
    return;
  }
  if (options.resumed) {
    client.log(`[wait] an earlier attempt may have sent ${id(pkg)}`);
    if (await client.poll(() => client.installable(pkg))) return;
  }

  if (!pkg.tarball) throw new Error(`${id(pkg)} has no tarball to publish`);
  client.log(`[publish] ${id(pkg)}`);
  const args = [
    "publish",
    pkg.tarball,
    "--access",
    "public",
    "--tag",
    options.directly ? pkg.channel : STAGED_TAG,
  ];
  // One attempt only: npm's own retries could send an accepted version again.
  args.push("--fetch-retries", "0");
  if (options.provenance) args.push("--provenance");
  const result = await client.npm(args);
  client.log(result.output.trim().replace(/^/gm, `[${pkg.name}] `));
  const accepted = result.ok || ALREADY_ACCEPTED.test(result.output);
  if (!accepted && REFUSED.test(result.output)) throw new Error(`npm refused ${id(pkg)}`);
  if (!accepted) client.log(`[wait] ${id(pkg)}: npm's answer was unclear, checking the registry`);

  const manifest = await waitUntilInstallable(client, pkg);
  if (result.ok) {
    const sha512 = createHash("sha512").update(await readFile(pkg.tarball));
    const integrity = `sha512-${sha512.digest("base64")}`;
    if (manifest.dist.integrity !== integrity) {
      throw new Error(`${id(pkg)} on npm is not the package this job built`);
    }
  }
  client.log(`[ready] ${id(pkg)}`);
};

/** A package may only replace an older version on its channel. */
const refuseOlder = async (client: Client, pkg: ReleasePackage) => {
  const current = (await client.packument(pkg.name))?.["dist-tags"][pkg.channel];
  if (current !== undefined && isOlder(pkg.version, current)) {
    throw new Error(`${pkg.name}'s ${pkg.channel} is ${current}, newer than ${pkg.version}`);
  }
};

/** Publishes every package under STAGED_TAG, or its channel with `directly`. */
export const stagePackages = async (
  packages: ReadonlyArray<ReleasePackage>,
  options: ReleaseOptions,
): Promise<void> => {
  const client = makeClient(options);
  if (options.directly) await settleAll(packages, (pkg) => refuseOlder(client, pkg));
  for (const group of releaseOrder(packages)) {
    await settleAll(group, (pkg) => publishOne(client, pkg, options));
  }
};

/**
 * Moves every package's channel tag, after checking that all of them can be
 * installed. With `directly`, only checks that npm shows the tags.
 */
export const promotePackages = async (
  packages: ReadonlyArray<ReleasePackage>,
  options: ReleaseOptions,
): Promise<void> => {
  const client = makeClient(options);
  const versions = new Map(packages.map((pkg) => [pkg.name, pkg.version]));

  await settleAll(packages, async (pkg) => {
    const manifest = await waitUntilInstallable(client, pkg);
    for (const [name, wanted] of Object.entries(manifest.dependencies ?? {})) {
      const releasing = versions.get(name);
      if (releasing !== undefined && wanted !== releasing) {
        throw new Error(`${id(pkg)} needs ${name}@${wanted}, but this release has ${releasing}`);
      }
    }
    await refuseOlder(client, pkg);
  });

  for (const pkg of releaseOrder(packages).flat()) {
    const moved = async () =>
      (await client.packument(pkg.name))?.["dist-tags"][pkg.channel] === pkg.version
        ? true
        : undefined;
    if (options.directly ? await client.poll(moved) : await moved()) {
      client.log(`[skip] ${pkg.name}: ${pkg.channel} is already ${pkg.version}`);
      continue;
    }
    if (options.directly) {
      throw new Error(`${id(pkg)} is on npm, but npm doesn't show it as ${pkg.channel}`);
    }
    const run = options.interactive ? client.npmAtTerminal : client.npm;
    const result = await run(["dist-tag", "add", id(pkg), pkg.channel]);
    if (!result.ok) {
      client.log(result.output.trim());
      throw new Error(
        `npm didn't move ${pkg.name}'s ${pkg.channel} to ${pkg.version}. In CI, the package's trusted publisher needs "Allow npm dist-tag". ` +
          "Or run `bun run scripts/publish-packages.ts --promote` where an npm maintainer is signed in. Packages already moved are skipped.",
      );
    }
    if (!(await client.poll(moved))) {
      throw new Error(`${pkg.name}: npm accepted the new ${pkg.channel} but doesn't show it yet`);
    }
    client.log(`[${pkg.channel}] ${id(pkg)}`);
  }
};
