import { InMemoryFileSystem, createApp, installDependencies } from "@cloudflare/worker-bundler";
import { packageImport, packageImports } from "@executor-js/sdk/package-imports";
import { takesBuiltInBuild, takesPreview } from "../contracts/page-route.ts";
import type { BuiltInPage, PageVendorSet } from "./page-built-in.ts";
import type { BuildOutcome } from "../contracts/host-api.ts";
import { defaultInstallLimits } from "../contracts/limits.ts";
import { codeTooLarge } from "./code-size.ts";
import { CompiledFileTooLarge, compiledFileSize } from "./compiled-file-size.ts";
import type { Plugin } from "esbuild";
import satisfies from "semver/functions/satisfies.js";
import { admitsEffect, builtWithNewerApps, servesAppsPin } from "./framework-pins.ts";
import maxSatisfying from "semver/ranges/max-satisfying.js";
import validRange from "semver/ranges/valid.js";
import { CONTRACT_VERSION } from "../../../apps-next/src/contract.ts";
import { entrySource } from "../../../apps-next/src/entry.ts";
import { servedSourceFile } from "../../../apps-next/src/internal/source-rule.ts";
import { VENDORED, buildVendor, externalsFor, vendorKeyFor, vendoredPackage } from "./vendor.ts";
import type { BuiltPreview } from "./preview-build.ts";
import { parseUrl } from "@executor-js/utils/url";

export const ENTRY = "__executor_app.ts";

const SERVER_CONDITIONS = ["workerd", "worker", "browser"];

const registrySpecifier = (specifier: string) =>
  /^[a-z][a-z0-9._-]*$/iu.test(specifier) ||
  (!/[:/\\]/u.test(specifier) && validRange(specifier) !== null);

type Outcome = BuildOutcome;

const failed = (message: string): Outcome => ({
  ok: false,
  error: { reason: "BuildFailed", message },
});

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const nodeBuiltins = new Set([
  "assert",
  "async_hooks",
  "buffer",
  "crypto",
  "diagnostics_channel",
  "dns",
  "events",
  "fs",
  "http",
  "https",
  "net",
  "os",
  "path",
  "process",
  "querystring",
  "stream",
  "string_decoder",
  "timers",
  "tls",
  "url",
  "util",
  "zlib",
  "worker_threads",
  "perf_hooks",
  "child_process",
]);

const runtimeModule = (specifier: string) =>
  specifier.startsWith("cloudflare:") ||
  specifier.startsWith("node:") ||
  specifier.startsWith(".") ||
  nodeBuiltins.has(specifier.split("/")[0] ?? "");

const lineOpensStatement = /^[^\S\n\r\u2028\u2029]*(?:import|export)\s/mu;
const endsWithKeyword = /(?:^|[\n\r\u2028\u2029])[^\S\n\r\u2028\u2029]*(?:import|export)\s$/u;

const statementImports = (code: string) => {
  const specifiers: Array<string> = [];
  const delimiter = /["'`;]/gu;
  const quote = /["']/gu;
  let start = 0;
  for (let at = delimiter.exec(code); at !== null; at = delimiter.exec(code)) {
    const before = code.slice(start, at.index);
    start = at.index;
    if (at[0] === ";" || at[0] === "`") continue;
    const opened = /^\sfrom\s$/u.test(before.slice(-6))
      ? lineOpensStatement.test(before.slice(0, -6))
      : endsWithKeyword.test(before);
    if (!opened) continue;
    quote.lastIndex = at.index + 1;
    const close = quote.exec(code)?.index;
    if (close === undefined) break;
    if (close === at.index + 1) continue;
    specifiers.push(code.slice(at.index + 1, close));
    delimiter.lastIndex = close + 1;
    start = close;
  }
  return specifiers;
};

const importsOf = (code: string) => [
  ...statementImports(code),
  ...[...code.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/gu)].flatMap((match) =>
    match[1] === undefined ? [] : [match[1]],
  ),
];

export interface ShippedVendorSet {
  readonly apps: string;
  readonly effect: string;
  readonly key: string;
  readonly subpaths?: ReadonlyArray<string> | undefined;
  readonly versions?: Readonly<Record<string, string>> | undefined;
  readonly entries?: ReadonlyArray<string> | undefined;
}

const LOCKFILES = ["package-lock.json", "bun.lock", "pnpm-lock.yaml", "yarn.lock", "bun.lockb"];

type Locked =
  | { readonly kind: "none" }
  | { readonly kind: "refused"; readonly reason: string }
  | {
      readonly kind: "read";
      readonly file: string;
      readonly versions: Readonly<Record<string, string>>;
    };

type Pin =
  | { readonly kind: "absent" }
  | { readonly kind: "pinned"; readonly version: string }
  | { readonly kind: "unreadable"; readonly reason: string };

const pattern = (name: string) => name.replace(/[.*+?^${}()|[\]\\/]/gu, "\\$&");

const oneOf = (file: string, name: string, versions: ReadonlyArray<string>): Pin => {
  const distinct = [...new Set(versions)];
  if (distinct.length === 0) return { kind: "absent" };
  if (distinct.length === 1) return { kind: "pinned", version: distinct[0]! };
  return {
    kind: "unreadable",
    reason: `${file} names ${name} at ${distinct.join(" and ")} and does not say which the app uses`,
  };
};

const all = (expression: RegExp, text: string) =>
  [...text.matchAll(expression)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));

const pnpmRootImporter = (text: string) => {
  const importers = /^importers:\n([\s\S]*?)(?=^\S|(?![\s\S]))/mu.exec(text)?.[1];
  if (importers === undefined) return undefined;
  return /^ {2}(?:\.|'\.'|"\."):\n([\s\S]*?)(?=^ {2}\S|(?![\s\S]))/mu.exec(importers)?.[1] ?? "";
};

const lockedPin = (file: string, text: string, name: string): Pin => {
  const quoted = pattern(name);
  if (file === "package-lock.json") {
    const lock = record(JSON.parse(text));
    if (lock === undefined) return { kind: "unreadable", reason: `${file} is not a JSON object` };
    const found =
      record(record(lock.packages)?.[`node_modules/${name}`])?.version ??
      record(record(lock.dependencies)?.[name])?.version;
    return typeof found === "string" ? { kind: "pinned", version: found } : { kind: "absent" };
  }
  const mentioned = new RegExp(`(^|[\\s"'/])${quoted}@`, "mu").test(text);
  const pin =
    file === "bun.lock"
      ? oneOf(
          file,
          name,
          all(new RegExp(`^\\s*"${quoted}": \\[\\s*"${quoted}@([^"]+)"`, "gmu"), text),
        )
      : file === "pnpm-lock.yaml"
        ? (() => {
            const root = pnpmRootImporter(text);
            if (root !== undefined)
              return oneOf(
                file,
                name,
                all(
                  new RegExp(
                    `^\\s+'?${quoted}'?:\\n\\s+specifier:[^\\n]*\\n\\s+version: '?([^\\s'(]+)`,
                    "gmu",
                  ),
                  root,
                ),
              );
            return oneOf(
              file,
              name,
              all(new RegExp(`^\\s+'?/?${quoted}@([^:'(\\s]+)'?:`, "gmu"), text),
            );
          })()
        : oneOf(
            file,
            name,
            all(new RegExp(`^"?${quoted}@[^\\n]*:\\n\\s+version:? "?([^"\\n]+)"?`, "gmu"), text),
          );
  if (
    pin.kind === "absent" &&
    mentioned &&
    !(file === "pnpm-lock.yaml" && pnpmRootImporter(text) !== undefined)
  )
    return { kind: "unreadable", reason: `${file} names ${name} in a form this host cannot read` };
  return pin;
};

const lockedVersions = (files: Readonly<Record<string, string>>): Locked => {
  const present = LOCKFILES.filter((name) => files[name] !== undefined);
  if (present.length === 0) return { kind: "none" };
  const versions: Record<string, string> = {};
  const from: Record<string, string> = {};
  for (const file of present) {
    if (file === "bun.lockb")
      return {
        kind: "refused",
        reason: `The app's bun.lockb cannot be read here. Commit a text lockfile instead (bun install --save-text-lockfile writes bun.lock), or remove it.`,
      };
    for (const name of VENDORED) {
      let pin: Pin;
      try {
        pin = lockedPin(file, files[file] ?? "", name);
      } catch {
        pin = { kind: "unreadable", reason: `${file} cannot be read` };
      }
      if (pin.kind === "unreadable")
        return {
          kind: "refused",
          reason: `The app's ${pin.reason}. Fix or remove it, so the build knows which version the app uses.`,
        };
      if (pin.kind === "absent") continue;
      const earlier = versions[name];
      if (earlier !== undefined && earlier !== pin.version)
        return {
          kind: "refused",
          reason: `The app's lockfiles disagree: ${from[name]} pins ${name} ${earlier} and ${file} pins ${name} ${pin.version}. Keep one lockfile.`,
        };
      versions[name] = pin.version;
      from[name] = file;
    }
  }
  const file = from.effect ?? Object.values(from)[0] ?? present[0]!;
  return { kind: "read", file, versions };
};

const DEPENDENCY_BYTES = 48 * 1024 * 1024;

const covered = (name: string, roots: ReadonlyArray<string> = VENDORED) =>
  roots.some((root) => root === name);

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

const metadataAccept = "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8";

// external: workerd reuses a pooled connection the registry may have just closed; the read then fails with no answer.
const METADATA_BYTES = 32 * 1024 * 1024;
const SILENCE_MS = 45_000;
const PREFLIGHT_MS = 120_000;
const INSTALL_MS = 240_000;

const inputDeadline = (
  silenceMs: number,
  preflightMs: number,
  installMs: number,
  builder: AbortSignal | undefined,
) => {
  const controller = new AbortController();
  const stop = (message: string) => controller.abort(new Error(message));
  const builderStopped = () => controller.abort(builder?.reason);
  if (builder?.aborted === true) builderStopped();
  else builder?.addEventListener("abort", builderStopped, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const total = setTimeout(
    () =>
      stop(
        `The registry was still sending the app's dependency metadata after ${preflightMs / 1000} seconds. No new version was activated; deploy again.`,
      ),
    preflightMs,
  );
  const quiet = () =>
    setTimeout(
      () =>
        stop(
          `The registry sent nothing for ${silenceMs / 1000} seconds while the build read the app's dependencies. No new version was activated; deploy again.`,
        ),
      silenceMs,
    );
  const by = <A>(work: Promise<A>): Promise<A> =>
    new Promise<A>((resolve, reject) => {
      if (controller.signal.aborted) return reject(controller.signal.reason);
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), {
        once: true,
      });
      work.then(resolve, reject);
    });
  return {
    signal: controller.signal,
    by,
    heard: () => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      timer = quiet();
    },
    installing: () => {
      clearTimeout(total);
      clearTimeout(timer);
      timer = setTimeout(
        () =>
          stop(
            `The build's dependencies did not install within ${installMs / 1000} seconds. No new version was activated; deploy again.`,
          ),
        installMs,
      );
    },
    done: () => {
      clearTimeout(total);
      clearTimeout(timer);
      builder?.removeEventListener("abort", builderStopped);
    },
  };
};

const boundedText = async (response: Response, heard: () => void) => {
  const reader = response.body?.getReader();
  if (reader === undefined) return null;
  const chunks: Array<Uint8Array> = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      heard();
      length += value.length;
      if (length > METADATA_BYTES)
        throw new Error(`its metadata is larger than ${megabytes(METADATA_BYTES)}`);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(bytes);
};

// external: npm encodings differ for the same scoped package, so its path is decoded before it is a key.
const packumentKey = (url: string) => {
  const parsed = parseUrl(url);
  if (parsed === null) return url;
  let path = parsed.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    path = parsed.pathname;
  }
  return `${parsed.origin}${path}`;
};

interface Packuments {
  readonly read: (url: string) => string | undefined;
  readonly keep: (url: string, text: string) => void;
  readonly serving: <A>(signal: AbortSignal, work: () => Promise<A>) => Promise<A>;
}

const servingWrappers = new WeakMap<typeof fetch, typeof fetch>();

const packumentsFor = (registry: string): Packuments => {
  const origin = parseUrl(registry)?.origin;
  const texts = new Map<string, string>();
  const metadata = (url: URL) =>
    origin !== undefined && url.origin === origin && !url.pathname.includes("/-/");
  return {
    read: (url) => texts.get(packumentKey(url)),
    keep: (url, text) => {
      texts.set(packumentKey(url), text);
    },
    // external: the installer reads registry metadata through the global fetch and offers no fetch option.
    // external: an install a deadline or cancel abandons keeps running and holds the global fetch, so the
    // wrapper passes through once the build settles or aborts, and later builds wrap what it wrapped.
    serving: async (signal, work) => {
      if (texts.size === 0 || signal.aborted) return work();
      let outer = globalThis.fetch;
      while (servingWrappers.has(outer)) outer = servingWrappers.get(outer) ?? outer;
      let live = true;
      const settle = () => {
        live = false;
        texts.clear();
      };
      signal.addEventListener("abort", settle, { once: true });
      const wrapper: typeof fetch = async (input, init) => {
        if (!live) return outer(input, init);
        const request = input instanceof Request ? input : undefined;
        (init?.signal ?? request?.signal)?.throwIfAborted();
        const url = parseUrl(request?.url ?? String(input));
        const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
        if (url !== null && method === "GET" && metadata(url)) {
          const text = texts.get(packumentKey(url.href));
          if (text !== undefined)
            return new Response(text, {
              status: 200,
              headers: { "content-type": "application/json" },
            });
        }
        return outer(input, init);
      };
      servingWrappers.set(wrapper, outer);
      globalThis.fetch = wrapper;
      try {
        return await work();
      } finally {
        signal.removeEventListener("abort", settle);
        settle();
        if (globalThis.fetch === wrapper) globalThis.fetch = outer;
      }
    },
  };
};

const registryRead = async (
  url: string,
  step: (what: string) => void,
  signal: AbortSignal,
  heard: () => void,
  packuments: Packuments,
): Promise<unknown> => {
  const known = packuments.read(url);
  if (known !== undefined) return JSON.parse(known) as unknown;
  const origin = new URL(url).origin;
  const attempt = async () => {
    let current = url;
    for (let hop = 0; hop <= 10; hop++) {
      const response = await fetch(current, {
        headers: { accept: metadataAccept },
        redirect: "manual",
        signal,
      });
      heard();
      const location =
        response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (location === null) {
        if (!response.ok) {
          await response.body?.cancel();
          return { answered: false } as const;
        }
        return { answered: true, metadata: await boundedText(response, heard) } as const;
      }
      await response.body?.cancel();
      const next = parseUrl(location, current);
      if (next === null || next.origin !== origin)
        throw new Error(
          `it redirected a metadata read to ${next === null ? "an invalid address" : next.origin}, outside the registry's own origin`,
        );
      current = next.href;
    }
    throw new Error("it redirected a metadata read too many times");
  };
  const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const read = await attempt().catch((first: unknown) => {
    if (signal.aborted) throw signal.reason;
    step(`registry read at ${origin} got no complete answer (${reason(first)}); sent once more`);
    return attempt().catch((second: unknown) => {
      throw new Error(
        `The build could not read package metadata from the registry at ${origin}: ${reason(first)}, and again when sent once more: ${reason(second)}`,
      );
    });
  });
  if (!read.answered) return undefined;
  if (read.metadata === null) return null;
  const parsed = JSON.parse(read.metadata) as unknown;
  packuments.keep(url, read.metadata);
  return parsed;
};

interface Resolved {
  readonly name: string;
  readonly version: string;
  readonly bytes: number | undefined;
}

const resolvedTree = async (
  registry: string,
  roots: ReadonlyArray<readonly [string, string]>,
  step: (what: string) => void,
  shared: ReadonlyArray<string>,
  signal: AbortSignal,
  heard: () => void,
  packuments: Packuments,
): Promise<ReadonlyArray<Resolved> | undefined> => {
  const base = registry.endsWith("/") ? registry : `${registry}/`;
  const seen = new Set<string>();
  const resolved: Array<Resolved> = [];
  let pending: ReadonlyArray<readonly [string, string]> = roots;
  while (pending.length > 0) {
    const next: Array<readonly [string, string]> = [];
    const answers = await Promise.all(
      pending.map(async ([declared, specifier]) => {
        const alias = specifier.startsWith("npm:") ? specifier.slice(4) : undefined;
        const at = alias === undefined ? -1 : alias.lastIndexOf("@");
        const name = alias === undefined ? declared : at > 0 ? alias.slice(0, at) : alias;
        const range = alias === undefined ? specifier : at > 0 ? alias.slice(at + 1) : "latest";
        const read = await registryRead(
          `${base}${name.replace("/", "%2f")}`,
          step,
          signal,
          heard,
          packuments,
        );
        if (read === undefined) return undefined;
        const metadata = record(read);
        const versions = record(metadata?.versions) ?? {};
        const tagged = record(metadata?.["dist-tags"])?.[range];
        const version =
          typeof tagged === "string" ? tagged : maxSatisfying(Object.keys(versions), range);
        if (version === null) return undefined;
        const chosen = record(versions[version]);
        const bytes = record(chosen?.dist)?.unpackedSize;
        return {
          name,
          version,
          bytes: typeof bytes === "number" ? bytes : undefined,
          dependencies: record(chosen?.dependencies) ?? {},
        };
      }),
    );
    for (const answer of answers) {
      if (answer === undefined) return undefined;
      const key = `${answer.name}@${answer.version}`;
      if (seen.has(key)) continue;
      seen.add(key);
      resolved.push({ name: answer.name, version: answer.version, bytes: answer.bytes });
      for (const [name, specifier] of Object.entries(answer.dependencies))
        if (!covered(name, shared) && typeof specifier === "string") next.push([name, specifier]);
    }
    pending = next.filter(([name]) => !resolved.some((done) => done.name === name));
  }
  return resolved;
};

const coveredConflicts = (
  fileSystem: InMemoryFileSystem,
  versions: Readonly<Record<string, string>>,
  shared: ReadonlyArray<string>,
) =>
  fileSystem
    .list("node_modules/")
    .filter((path) => /^node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/u.test(path))
    .flatMap((path) => {
      const manifest = record(JSON.parse(fileSystem.read(path) ?? "null"));
      const name = manifest?.name;
      if (typeof name !== "string" || covered(name, shared)) return [];
      const optional = record(manifest?.peerDependenciesMeta) ?? {};
      return shared.flatMap((vendored) => {
        const version = versions[vendored];
        const range =
          record(manifest?.dependencies)?.[vendored] ??
          (record(optional[vendored])?.optional === true
            ? undefined
            : record(manifest?.peerDependencies)?.[vendored]);
        return typeof range === "string" && version !== undefined && !satisfies(version, range)
          ? [`${name}@${String(manifest?.version)} needs ${vendored} ${range}`]
          : [];
      });
    });

const shippedFor = (
  shipped: ReadonlyArray<ShippedVendorSet>,
  apps: unknown,
  wanted: Readonly<Record<string, unknown>>,
  locked: Locked,
) =>
  shipped.find(
    (set) =>
      set.apps === apps &&
      set.entries !== undefined &&
      VENDORED.every((name) => {
        const version = set.versions?.[name];
        if (version === undefined) return false;
        if (locked.kind === "read") return locked.versions[name] === version;
        const range = wanted[name];
        return typeof range === "string" && satisfies(version, range);
      }),
  );

const whyTheRegistry = (
  locked: Locked,
  wanted: Readonly<Record<string, unknown>>,
  shipped: ShippedVendorSet,
) => {
  const others = Object.keys(wanted).filter(
    (name) => !VENDORED.some((vendored) => vendored === name),
  );
  if (others.length > 0) return `the app also depends on ${others.join(", ")}`;
  if (locked.kind === "read")
    return `the app's ${locked.file} pins ${VENDORED.map((name) => `${name} ${locked.versions[name] ?? "(not locked)"}`).join(" and ")}`;
  if (shipped.versions === undefined) return "this host's shipped set records no versions";
  return `the app asks for ${VENDORED.map((name) => `${name} ${String(wanted[name] ?? "(not declared)")}`).join(" and ")}`;
};

const coveredPageVendor = (
  offered: PageVendorSet,
  declared: Readonly<Record<string, unknown>>,
): PageVendorSet => {
  const covered = new Set(
    Object.entries(offered.versions)
      .filter(([name, version]) => declared[name] === undefined || declared[name] === version)
      .map(([name]) => name),
  );
  return {
    ...offered,
    versions: Object.fromEntries(
      Object.entries(offered.versions).filter(([name]) => covered.has(name)),
    ),
    packages: Object.fromEntries(
      Object.entries(offered.packages).filter(
        ([name]) =>
          covered.has(name) || (!Object.hasOwn(offered.versions, name) && covered.has("react-dom")),
      ),
    ),
  };
};

export const buildApp = async (
  files: Readonly<Record<string, string>>,
  options: {
    readonly registry: string;
    readonly apps: Readonly<Record<string, string>>;
    readonly vendor: {
      readonly get: (key: string) => Promise<boolean>;
      readonly put?:
        | ((key: string, modules: Readonly<Record<string, string>>) => Promise<void>)
        | undefined;
      readonly supported?:
        | ReadonlyArray<{ readonly apps: string; readonly effect: string }>
        | undefined;
      readonly shipped?: ReadonlyArray<ShippedVendorSet> | undefined;
    };
    readonly dependencyBytes?: number | undefined;
    readonly silenceMs?: number | undefined;
    readonly pageVendor?: (() => Promise<PageVendorSet | undefined>) | undefined;
    readonly readPageChunk?: ((path: string) => Promise<string>) | undefined;
    readonly builtInPages?: boolean | undefined;
    readonly pageMode?: "files" | "surface" | "surface-then-files" | undefined;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<Outcome> => {
  const started = Date.now();
  const step = (what: string) =>
    console.log(`[apps-host build] ${what} (${Date.now() - started} ms)`);
  const memory = () => {
    const usage = (
      globalThis as {
        readonly process?: {
          readonly memoryUsage?: () => { readonly rss: number; readonly heapUsed: number };
        };
      }
    ).process?.memoryUsage?.();
    return usage === undefined
      ? "memory not reported"
      : `memory rss ${usage.rss} heapUsed ${usage.heapUsed}`;
  };
  const held = (fileSystem: InMemoryFileSystem) => {
    const paths = fileSystem.list("");
    const bytes = paths.reduce((sum, path) => sum + (fileSystem.read(path)?.length ?? 0), 0);
    return `${paths.length} files held, ${bytes} characters`;
  };
  step(
    `began: ${Object.keys(files).length} files, registry ${options.registry === "" ? "npm" : options.registry}; ${memory()}`,
  );
  const manifest = record(JSON.parse(files["package.json"] ?? "null"));
  if (manifest === undefined) return failed("The app has no valid package.json.");
  if (files["index.ts"] === undefined)
    return failed(
      "The app has no index.ts. It must export the app's Layer as `app`: export const app = Layer.mergeAll(...).",
    );
  const uploaded = Object.keys(files).filter((path) => path.split("/").includes("node_modules"));
  if (uploaded.length > 0)
    return failed(
      `Source files may not include node_modules (${uploaded.slice(0, 3).join(", ")}${uploaded.length > 3 ? ", ..." : ""}). Declare each package in package.json dependencies with a registry version range; the build installs it.`,
    );
  const dependencies = record(manifest.dependencies) ?? {};
  const unusual = Object.entries(dependencies).filter(
    ([, specifier]) => typeof specifier !== "string" || !registrySpecifier(specifier),
  );
  if (unusual.length > 0)
    return failed(
      `package.json dependencies may name only registry version ranges, such as "^4.1.6", or a tag such as "latest": ${unusual.map(([name, specifier]) => `"${name}": ${JSON.stringify(specifier)}`).join(", ")} is not one. Addresses, git, file and link specifiers and npm: aliases are refused; publish the package and depend on its version.`,
    );
  if (dependencies.effect === undefined)
    return failed(
      'The app must declare "effect" in package.json dependencies. Apps bring their own Effect.',
    );
  const appsManifest = record(JSON.parse(options.apps["package.json"] ?? "null"));
  const appsDependencies = record(appsManifest?.dependencies) ?? {};
  const askedApps = dependencies.apps;
  const hostApps = appsManifest?.version;
  if (!servesAppsPin(appsManifest, askedApps))
    return failed(
      `The app asks for apps ${askedApps}, and this host runs apps ${hostApps}. Set "apps": "${hostApps}" in package.json dependencies.`,
    );
  const builtWith = builtWithNewerApps(appsManifest, askedApps);
  const sources = Object.entries(files)
    .filter(([path]) => !path.startsWith("ui/"))
    .map(([, content]) => content);
  const declared = Object.entries(
    record(record(appsManifest?.executor)?.subpathDependencies) ?? {},
  ).flatMap(([subpath, names]) => {
    const pattern = new RegExp(
      `["']apps${subpath.slice(1).replaceAll("/", "\\/")}(?:\\/[^"']*)?["']`,
      "u",
    );
    return Array.isArray(names)
      ? [
          {
            subpath,
            names: names.filter((name): name is string => typeof name === "string"),
            imported: sources.some((content) => pattern.test(content)),
          },
        ]
      : [];
  });
  const unused = declared.flatMap((part) => (part.imported ? [] : part.names));
  const subpaths = declared.flatMap((part) => (part.imported ? [part.subpath] : [])).sort();
  const subpathPackages = declared.flatMap((part) => (part.imported ? part.names : []));
  const wanted: Record<string, unknown> = {
    ...Object.fromEntries(
      Object.entries(appsDependencies).filter(([name]) => !unused.includes(name)),
    ),
    ...dependencies,
  };
  delete wanted.apps;
  const packageOf = (specifier: string) =>
    specifier
      .split("/")
      .slice(0, specifier.startsWith("@") ? 2 : 1)
      .join("/");
  const takesPage = options.builtInPages !== false && takesBuiltInBuild(Object.keys(files));
  const offeredPage = takesPage ? await options.pageVendor?.() : undefined;
  const pageVendor =
    offeredPage === undefined ? undefined : coveredPageVendor(offeredPage, dependencies);
  if (pageVendor !== undefined && takesPage) {
    const serverImports = new Set(
      Object.entries(files)
        .filter(([path]) => !path.startsWith("ui/") && /\.[cm]?[jt]sx?$/u.test(path))
        .flatMap(([path, code]) =>
          importsOf(code).map((specifier) => {
            if (!specifier.startsWith("#")) return specifier;
            const mapped = packageImport((file) => files[file] ?? null, path, specifier, [
              "import",
              "production",
              ...SERVER_CONDITIONS,
            ]);
            return "target" in mapped ? mapped.target : specifier;
          }),
        )
        .map(packageOf),
    );
    for (const [name, version] of Object.entries(pageVendor.versions))
      if (wanted[name] === version && !serverImports.has(name)) delete wanted[name];
  }
  const locked = lockedVersions(files);
  if (locked.kind === "refused") return failed(locked.reason);
  const candidate = shippedFor(
    (options.vendor.shipped ?? [])
      .filter(
        (set) =>
          subpaths.every((subpath) => (set.subpaths ?? []).includes(subpath)) &&
          subpathPackages.every((name) => {
            const version = set.versions?.[name];
            const range = wanted[name];
            return version !== undefined && typeof range === "string" && satisfies(version, range);
          }),
      )
      .toSorted((a, b) => (a.subpaths ?? []).length - (b.subpaths ?? []).length),
    appsManifest?.version,
    wanted,
    locked,
  );
  const shippedCandidate =
    candidate === undefined ? false : await options.vendor.get(candidate.key);
  const shipped = shippedCandidate ? candidate : undefined;
  const shared: ReadonlyArray<string> =
    shipped === undefined ? VENDORED : [...VENDORED, ...subpathPackages];
  const pinned =
    locked.kind === "read" && shipped === undefined
      ? Object.fromEntries(
          Object.entries(locked.versions).filter(([name]) => wanted[name] !== undefined),
        )
      : {};
  const others = Object.fromEntries(
    Object.entries(wanted).filter(
      (entry): entry is [string, string] =>
        !covered(entry[0], shared) && typeof entry[1] === "string",
    ),
  );
  const input: Record<string, string> = { ...files };
  input["package.json"] = JSON.stringify({
    ...manifest,
    dependencies: shipped === undefined ? { ...wanted, ...pinned } : others,
  });
  if (shipped !== undefined)
    for (const name of shared)
      input[`node_modules/${name}/package.json`] = JSON.stringify({
        name,
        version: shipped.versions?.[name],
      });
  for (const [path, content] of Object.entries(options.apps))
    input[`node_modules/apps/${path}`] = content;
  const inputs = inputDeadline(
    options.silenceMs ?? SILENCE_MS,
    PREFLIGHT_MS,
    INSTALL_MS,
    options.signal,
  );
  inputs.heard();
  const registry = options.registry === "" ? "https://registry.npmjs.org/" : options.registry;
  const packuments = packumentsFor(registry);
  try {
    const fileSystem = new InMemoryFileSystem(input);
    if (shipped !== undefined && Object.keys(others).length > 0) {
      const tree = await inputs.by(
        resolvedTree(
          registry,
          Object.entries(others),
          step,
          shared,
          inputs.signal,
          inputs.heard,
          packuments,
        ),
      );
      const total = tree?.reduce((sum, entry) => sum + (entry.bytes ?? 0), 0) ?? 0;
      const unsized = tree?.filter((entry) => entry.bytes === undefined) ?? [];
      if (unsized.length > 0)
        step(
          `${unsized.length} of the app's dependencies publish no unpacked size (${unsized
            .slice(0, 3)
            .map((entry) => `${entry.name}@${entry.version}`)
            .join(", ")}); the installer's own byte limits bound them`,
        );
      const limit = options.dependencyBytes ?? DEPENDENCY_BYTES;
      if (tree !== undefined && total > limit)
        return failed(
          `The app's own dependencies unpack to ${megabytes(total)} against the ${megabytes(limit)} a build here may hold, before anything was fetched. The largest: ${[
            ...tree,
          ]
            .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
            .slice(0, 3)
            .map((entry) => `${entry.name}@${entry.version} (${megabytes(entry.bytes ?? 0)})`)
            .join(", ")}. Effect and the SQL packages come from the host and do not count.`,
        );
    }
    inputs.installing();
    const installed =
      shipped !== undefined && Object.keys(others).length === 0
        ? { warnings: [] }
        : await inputs.by(
            packuments.serving(inputs.signal, () =>
              installDependencies(fileSystem, {
                ...(options.registry === "" ? {} : { registry: options.registry }),
                limits: defaultInstallLimits,
                tarballFetch: (input: RequestInfo | URL) =>
                  Promise.reject(
                    new Error(
                      `The build fetches packages only from the registry, not from ${new URL(input instanceof Request ? input.url : String(input)).origin}.`,
                    ),
                  ),
              }),
            ),
          );
    inputs.done();
    const offered = options.vendor.shipped?.[0];
    if (installed.warnings.length > 0)
      return failed(
        offered === undefined
          ? installed.warnings.join("\n")
          : `${installed.warnings.join("\n")}\nThis host ships ${Object.entries(
              offered.versions ?? { effect: offered.effect },
            )
              .filter(([name]) => VENDORED.some((vendored) => vendored === name))
              .map(([name, version]) => `${name} ${version}`)
              .join(
                " and ",
              )} for apps ${offered.apps}, but ${whyTheRegistry(locked, wanted, offered)}, so the build installs from the npm registry at ${options.registry === "" ? "https://registry.npmjs.org" : options.registry}, and that install failed.`,
      );
    const installMs = Date.now() - started;
    step(`dependencies ready; ${held(fileSystem)}; ${memory()}`);
    const conflicts =
      shipped?.versions === undefined ? [] : coveredConflicts(fileSystem, shipped.versions, shared);
    if (conflicts.length > 0)
      return failed(
        `${conflicts.slice(0, 3).join("; ")}, but every app here runs ${VENDORED.map((name) => `${name} ${shipped?.versions?.[name] ?? "?"}`).join(" and ")}. Use versions of those packages that work with them.`,
      );
    const effectManifest = record(
      JSON.parse(fileSystem.read("node_modules/effect/package.json") ?? "null"),
    );
    const effectVersion = shipped?.versions?.effect ?? effectManifest?.version;
    if (typeof effectVersion !== "string")
      return failed('The app\'s "effect" dependency did not install.');
    const supported = record(appsManifest?.peerDependencies)?.effect;
    if (!admitsEffect(appsManifest, effectVersion))
      return failed(
        `The app installs effect ${effectVersion}, but apps ${String(appsManifest?.version)} works with effect ${supported}. Set "effect" in package.json dependencies to a version in that range${locked.kind === "read" && locked.versions.effect === effectVersion ? `, and update ${locked.file}, which pins effect ${effectVersion}` : ""}.`,
      );
    fileSystem.write(
      ENTRY,
      entrySource({
        migrations: Object.keys(files).flatMap((path) =>
          path.startsWith("migrations/") && !path.slice("migrations/".length).includes("/")
            ? [path.slice("migrations/".length)]
            : [],
        ),
        appsVersion: typeof appsManifest?.version === "string" ? appsManifest.version : "unknown",
        effectVersion,
      }),
    );
    step("bundling began");
    const ownFileSize = compiledFileSize(fileSystem);
    let sourceBytes = 0;
    const appSource: Plugin = {
      name: "executor-app-source",
      setup(build) {
        build.onLoad({ filter: /(^|\/)apps\/src\/internal\/source-files\.ts$/ }, () => {
          const served = Object.fromEntries(
            Object.entries(files).filter(([path]) => servedSourceFile(path)),
          );
          const contents = `export const sourceFiles = ${JSON.stringify(served)};\nexport const setSourceFiles = () => {};\n`;
          sourceBytes = contents.length;
          return { contents, loader: "js" };
        });
      },
    };
    const built = await createApp({
      files: fileSystem,
      installDependencies: false,
      server: ENTRY,
      conditions: SERVER_CONDITIONS,
      loader: { ".md": "text", ".sql": "text" },
      __dangerouslyUseEsBuildPluginsDoNotUseOrYouWillBeFired: [
        ownFileSize.plugin,
        packageImports((path) => fileSystem.read(path)),
        appSource,
        externalsFor(shared),
      ],
    }).catch((error: unknown) => {
      if (ownFileSize.tooLarge() !== undefined) return undefined;
      throw error;
    });
    const tooLargeFile = ownFileSize.tooLarge();
    if (built === undefined || tooLargeFile !== undefined)
      return {
        ok: false,
        error: {
          reason: "BuildFailed",
          message: `${tooLargeFile} is over the compiled-file limit.`,
          tooLargeFile,
        },
      };
    const bundledMs = Date.now() - started - installMs;
    step(
      `bundled in ${bundledMs} ms; ${Object.values(built.modules).reduce(
        (sum: number, module) =>
          sum +
          (typeof module === "string"
            ? module.length
            : typeof module === "object" &&
                module !== null &&
                "js" in module &&
                typeof module.js === "string"
              ? module.js.length
              : 0),
        0,
      )} characters of modules; ${memory()}`,
    );
    const modules: Record<
      string,
      string | { readonly js: string } | { readonly json: unknown } | { readonly text: string }
    > = {};
    for (const [name, module] of Object.entries(built.modules)) {
      if (typeof module === "string") modules[name] = module;
      else if (
        typeof module === "object" &&
        module !== null &&
        "js" in module &&
        typeof module.js === "string"
      )
        modules[name] = { js: module.js };
      else if (typeof module === "object" && module !== null && "json" in module)
        modules[name] = { json: module.json };
      else if (
        typeof module === "object" &&
        module !== null &&
        "text" in module &&
        typeof module.text === "string"
      )
        modules[name] = { text: module.text };
      else return failed(`The build produced module ${name} of a kind the host cannot load.`);
    }
    const unresolved = [
      ...new Set(
        Object.values(modules).flatMap((module) =>
          typeof module === "string"
            ? importsOf(module)
            : "js" in module
              ? importsOf(module.js)
              : [],
        ),
      ),
    ].filter((specifier) => !runtimeModule(specifier));
    const vendored = unresolved
      .filter((specifier) => vendoredPackage(specifier, shared) !== undefined)
      .sort();
    const missing = unresolved.filter(
      (specifier) => vendoredPackage(specifier, shared) === undefined,
    );
    const unmapped = missing.filter((specifier) => specifier.startsWith("#"));
    if (unmapped.length > 0)
      return failed(
        `The build could not resolve ${unmapped.map((name) => `"${name}"`).join(", ")} through the imports of the package.json of the code that imports it.`,
      );
    if (missing.length > 0)
      return failed(
        `The build could not resolve ${missing.map((name) => `"${name}"`).join(", ")}. Add each package the app imports to package.json dependencies.`,
      );
    step(`modules ready: ${Object.keys(modules).length}`);
    const tooLarge = codeTooLarge(modules);
    if (tooLarge !== undefined)
      return failed(
        sourceBytes === 0
          ? tooLarge
          : `${tooLarge} The app's own text files bundled for apps/source account for ${sourceBytes.toLocaleString("en-US")} characters of it.`,
      );
    const set =
      vendored.length === 0
        ? undefined
        : shipped !== undefined
          ? { key: shipped.key, entries: shipped.entries ?? [] }
          : await vendorKeyFor(fileSystem);
    const outside = vendored.filter((specifier) => !(set?.entries.includes(specifier) ?? true));
    if (outside.length > 0)
      return failed(
        `The app imports ${outside.map((name) => `"${name}"`).join(", ")}, which no package shared with every app exports. Import only a package's public entry points.`,
      );
    const key = set?.key ?? null;
    step(
      `vendor set ${key ?? "none"} chosen (${vendored.length} imports, ${shipped === undefined ? "not shipped" : "shipped"})`,
    );
    const vendorStarted = Date.now();
    const cached =
      set === undefined || shipped !== undefined || (await options.vendor.get(set.key));
    step(`vendor set ${cached ? "found stored" : "not stored yet"}`);
    if (set !== undefined && !cached) {
      if (options.vendor.put === undefined) {
        const asked = `apps ${typeof dependencies.apps === "string" ? dependencies.apps : "(not declared)"} with effect ${effectVersion}`;
        const supported = options.vendor.supported ?? [];
        const first = supported[0];
        return failed(
          first === undefined
            ? `This host runs only the library versions it has prepared, and none matches the app's ${asked}. Use an apps release this host supports, with the Effect version it pins.`
            : `This host runs only the library versions it has prepared. The app asks for ${asked}; this host supports ${supported.map((pair) => `apps ${pair.apps} with effect ${pair.effect}`).join(", ")}. In package.json dependencies, set "apps": "${first.apps}" and "effect": "${first.effect}".`,
        );
      }
      const vendorModules = await buildVendor(fileSystem, set.entries);
      step(
        `vendor set built: ${Object.keys(vendorModules).length} modules, ${Object.values(vendorModules).reduce((sum, module) => sum + module.length, 0)} characters`,
      );
      await options.vendor.put(set.key, vendorModules);
      step("vendor set sent to the host");
    }
    const vendorMs = Date.now() - vendorStarted;
    step(`vendor set ${key ?? "none"} ${cached ? "already stored" : "stored"}; done`);
    let page: BuiltInPage | undefined;
    if (takesPage) {
      if (pageVendor === undefined)
        return failed(
          "The page (ui/): this Executor ships no page vendor set (vendor/page-files.json beside its vendor sets), so it cannot build a page itself. Build ui/ yourself and deploy ui/dist/.",
        );
      step("page build began");
      try {
        const { buildBuiltInPage } = await import("./page-built-in.ts");
        const pageMode = options.pageMode ?? "files";
        const pageBuild = (surface: boolean) =>
          buildBuiltInPage(fileSystem, files, {
            registry: options.registry,
            effectVersion,
            effectInstalled: shipped === undefined,
            vendor: pageVendor,
            readChunk: options.readPageChunk,
            surface,
          });
        page =
          pageMode === "files"
            ? await pageBuild(false)
            : await pageBuild(true).catch((error: unknown) => {
                if (
                  pageMode === "surface" ||
                  !(error instanceof Error && error.name === "OutsidePageSurface")
                )
                  throw error;
                step(`page built against the file set: ${error.message}`);
                return pageBuild(false);
              });
      } catch (error) {
        if (error instanceof CompiledFileTooLarge)
          return {
            ok: false,
            error: { reason: "BuildFailed", message: error.message, tooLargeFile: error.path },
          };
        const message = error instanceof Error ? error.message : String(error);
        step(`page build failed: ${message}`);
        return failed(`The page (ui/): ${message}`);
      }
      step(
        `page built in ${page.buildMs} ms: ${page.files.length} files; ${held(fileSystem)}; ${memory()}`,
      );
    }
    let preview: BuiltPreview | undefined;
    let previewWarning: string | undefined;
    if (takesPage && takesPreview(files)) {
      step("preview build began");
      if (pageVendor === undefined)
        previewWarning =
          "The preview (preview.ts) was not built: this Executor ships no page vendor set to build it with.";
      else
        try {
          const { buildPreview } = await import("./preview-build.ts");
          preview = await buildPreview(fileSystem, files, {
            vendor: pageVendor,
            readChunk:
              options.readPageChunk ??
              ((path) =>
                Promise.reject(
                  new Error(
                    `${path}: this host gives the preview build no way to read its page vendor set`,
                  ),
                )),
          });
          step(
            `preview built in ${preview.buildMs} ms: ${preview.files.length} files; ${memory()}`,
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          step(`preview build failed: ${message}`);
          previewWarning = `The preview (preview.ts) was not built, so the app's listing shows none: ${message}`;
        }
    }
    return {
      ok: true,
      value: {
        mainModule: built.mainModule,
        modules,
        vendor: key,
        contractVersion: CONTRACT_VERSION,
        installMs,
        bundleMs: bundledMs,
        vendorMs,
        vendorCached: cached,
        elapsedMs: Date.now() - started,
        ...(page === undefined ? {} : { page }),
        ...(preview === undefined ? {} : { preview }),
        ...(previewWarning === undefined ? {} : { warnings: [previewWarning] }),
        ...(builtWith === undefined ? {} : { appsVersion: builtWith }),
      },
    };
  } catch (error) {
    inputs.done();
    step(`failed: ${error instanceof Error ? error.message : String(error)}`);
    return failed(error instanceof Error ? error.message : String(error));
  }
};
