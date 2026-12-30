import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { VENDORED, vendorSetFor } from "../worker/vendor.ts";
import { publishPageVendorSet } from "./page-vendor-set.ts";
import { installWithRetries } from "./vendor-install.ts";

export interface PublishedVendorSet {
  readonly apps: string;
  readonly effect: string;
  readonly key: string;
  readonly subpaths: ReadonlyArray<string>;
  readonly versions: Readonly<Record<string, string>>;
  readonly entries: ReadonlyArray<string>;
  readonly bytes: number;
}

const NPM_REGISTRY = "https://registry.npmjs.org";

const compiledEsbuild = async () =>
  WebAssembly.compile(
    await readFile(createRequire(import.meta.url).resolve("esbuild-wasm/esbuild.wasm")),
  );
const appsNext = fileURLToPath(new URL("../../../apps-next", import.meta.url));

class IntegrityMismatch extends Error {
  override readonly name = "IntegrityMismatch";
}

const tarballPackage = (url: URL) => {
  const [, scopeOrName, nameOrDash, dashOrFile, file] = url.pathname.split("/");
  if (scopeOrName?.startsWith("@") === true && dashOrFile === "-" && file !== undefined)
    return { name: `${scopeOrName}/${nameOrDash}`, file };
  if (nameOrDash === "-" && dashOrFile !== undefined)
    return { name: scopeOrName ?? "", file: dashOrFile };
  return undefined;
};

const checkedFetch =
  (send: typeof globalThis.fetch, registry: string): typeof globalThis.fetch =>
  async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== registry)
      throw Object.assign(new Error(`${url.origin} is not the registry`), {
        name: "NetworkRefused",
      });
    const response = await send(input, init);
    const tarball = tarballPackage(url);
    if (tarball === undefined || !response.ok) return response;
    const version = tarball.file
      .replace(/\.tgz$/u, "")
      .slice(tarball.name.split("/").pop()!.length + 1);
    const metadata = (await (await send(`${registry}/${tarball.name}/${version}`)).json()) as {
      readonly dist?: { readonly integrity?: string };
    };
    const integrity = metadata.dist?.integrity ?? "";
    const bytes = new Uint8Array(await response.arrayBuffer());
    const digest = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
    if (!integrity.startsWith("sha512-") || digest !== integrity)
      throw new IntegrityMismatch(
        `${tarball.name}@${version} does not match the registry's integrity`,
      );
    return new Response(bytes, { status: response.status, headers: response.headers });
  };

const importedFrom = async (directory: string, names: ReadonlyArray<string>) => {
  const found = new Set<string>();
  const walk = async (relative: string): Promise<void> => {
    for (const entry of await readdir(join(directory, relative), { withFileTypes: true })) {
      const path = join(relative, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(?:[cm]?[jt]sx?)$/u.test(entry.name) && !entry.name.endsWith(".d.ts"))
        for (const match of (await readFile(join(directory, path), "utf8")).matchAll(
          /(?:\bfrom\s*|(?<!\btypeof\s+)\bimport\s*\(\s*|\bimport\s+)["']([^"'./][^"']*)["']/gu,
        )) {
          const specifier = match[1] ?? "";
          if (names.some((name) => specifier === name || specifier.startsWith(`${name}/`)))
            found.add(specifier);
        }
    }
  };
  await walk("src");
  return [...found].sort();
};

export const publishVendorSets = async (
  directory: string,
  {
    pageFiles = true,
    registry = NPM_REGISTRY,
  }: { readonly pageFiles?: boolean; readonly registry?: string } = {},
): Promise<ReadonlyArray<PublishedVendorSet>> => {
  const manifest = JSON.parse(await readFile(join(appsNext, "package.json"), "utf8")) as {
    readonly version: string;
    readonly dependencies?: Record<string, string>;
    readonly optionalDependencies?: Record<string, string>;
    readonly peerDependencies?: Record<string, string>;
    readonly executor?: {
      readonly subpathDependencies?: Readonly<Record<string, ReadonlyArray<string>>>;
    };
  };
  const effect = manifest.peerDependencies?.effect;
  if (effect === undefined) throw new Error("The apps package names no effect peer version");
  const declared = Object.entries(manifest.executor?.subpathDependencies ?? {}).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const versionOf = (name: string) => {
    const version = manifest.dependencies?.[name] ?? manifest.optionalDependencies?.[name];
    if (version === undefined)
      throw new Error(`The apps package lists ${name} under a subpath but does not depend on it`);
    return version;
  };
  if (!("self" in globalThis)) Object.assign(globalThis, { self: globalThis });
  const send = globalThis.fetch;
  globalThis.fetch = checkedFetch(send, registry);
  try {
    await mkdir(join(directory, "vendor"), { recursive: true });
    const singles = await Promise.all(
      declared.map(async ([subpath, names]) => ({
        subpaths: [subpath],
        roots: [...VENDORED, ...names],
        imported: await importedFrom(appsNext, names),
      })),
    );
    const plans: ReadonlyArray<{
      readonly subpaths: ReadonlyArray<string>;
      readonly roots: ReadonlyArray<string>;
      readonly imported: ReadonlyArray<string>;
    }> = [
      { subpaths: [], roots: [...VENDORED], imported: [] },
      ...singles,
      ...(singles.length > 1
        ? [
            {
              subpaths: singles.flatMap((plan) => plan.subpaths),
              roots: [...new Set(singles.flatMap((plan) => plan.roots))],
              imported: [...new Set(singles.flatMap((plan) => plan.imported))],
            },
          ]
        : []),
    ];
    const published: Array<PublishedVendorSet> = [];
    for (const plan of plans) {
      const started = Date.now();
      const files = await installWithRetries(
        "apps-platform-vendor-set",
        {
          ...manifest.dependencies,
          ...Object.fromEntries(
            plan.roots
              .filter((name) => name !== "effect")
              .map((name) => [name, versionOf(name)] as const),
          ),
          effect,
        },
        { registry, transitive: true },
      );
      const set = await vendorSetFor(files, await compiledEsbuild(), plan.roots, plan.imported);
      const body = JSON.stringify(set.modules);
      await writeFile(join(directory, "vendor", `${set.key}.json`), body);
      const versions = Object.fromEntries(
        set.packages.map((name) => {
          const found = JSON.parse(files.read(`node_modules/${name}/package.json`) ?? "{}") as {
            readonly version?: string;
          };
          if (found.version === undefined) throw new Error(`${name} installed with no version`);
          return [name, found.version] as const;
        }),
      );
      published.push({
        apps: manifest.version,
        effect,
        key: set.key,
        subpaths: plan.subpaths,
        versions,
        entries: set.entries,
        bytes: Buffer.byteLength(body),
      });
      console.log(
        `vendor set ${set.key}: ${Buffer.byteLength(body)} bytes, built in ${Date.now() - started} ms, peak memory ${process.resourceUsage().maxRSS * 1024} bytes`,
      );
    }
    await writeFile(join(directory, "vendor", "supported.json"), JSON.stringify(published));
    if (pageFiles) await publishPageVendorSet(directory, registry);
    return published;
  } finally {
    globalThis.fetch = send;
  }
};
