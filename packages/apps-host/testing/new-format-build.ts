import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { register } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PageVendorSet } from "../src/worker/page-built-in.ts";

const appsNext = fileURLToPath(new URL("../../apps-next/", import.meta.url));
const installed = join(appsNext, "node_modules");
const pagePackages = ["effect", "react", "react-dom", "scheduler", "@effect/atom-react"];

const walk = (root: string, inside = ""): ReadonlyArray<string> =>
  readdirSync(join(root, inside), { withFileTypes: true }).flatMap((entry) =>
    entry.name === "node_modules"
      ? []
      : entry.isDirectory()
        ? walk(root, `${inside}${entry.name}/`)
        : [`${inside}${entry.name}`],
  );

const manifestOf = (name: string) =>
  JSON.parse(readFileSync(join(installed, name, "package.json"), "utf8")) as {
    readonly version: string;
  };

const textFiles = (root: string, keep: RegExp) =>
  Object.fromEntries(
    walk(root)
      .filter((file) => keep.test(file) && !file.endsWith(".test.ts"))
      .map((file) => [file, readFileSync(join(root, file), "utf8")]),
  );

export const testAppFiles = (name: string) =>
  textFiles(join(appsNext, "test-apps", name), /\.(?:tsx?|json|sql|html|css|svg)$/u);

let prepared: Promise<{
  readonly buildApp: typeof import("../src/worker/build.ts").buildApp;
  readonly vendor: typeof import("../src/worker/vendor.ts");
}>;

const newFormatBuilder = () =>
  (prepared ??= (async () => {
    register("./bundler-in-node-hooks.mjs", import.meta.url);
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { userAgent: "Cloudflare-Workers" },
    });
    if (!("self" in globalThis)) Object.assign(globalThis, { self: globalThis });
    const { buildApp } = await import("../src/worker/build.ts");
    return { buildApp, vendor: await import("../src/worker/vendor.ts") };
  })());

export interface PagePackage {
  readonly manifest: unknown;
  readonly files: Readonly<Record<string, string>>;
}

export const buildNewFormatApp = async (
  files: Readonly<Record<string, string>>,
  options: {
    readonly registry: string;
    readonly pagePackages: Readonly<Record<string, PagePackage>>;
  },
) => {
  const { buildApp, vendor } = await newFormatBuilder();
  const { InMemoryFileSystem } = await import("@cloudflare/worker-bundler");
  const apps = {
    "package.json": readFileSync(join(appsNext, "package.json"), "utf8"),
    ...Object.fromEntries(
      Object.entries(textFiles(join(appsNext, "src"), /\.(?:ts|css)$/u)).map(([file, text]) => [
        `src/${file}`,
        text,
      ]),
    ),
  };
  const versions = Object.fromEntries(
    pagePackages
      .filter((name) => name !== "scheduler")
      .map((name) => [name, manifestOf(name).version]),
  );
  const effect = new InMemoryFileSystem(
    Object.fromEntries(
      walk(join(installed, "effect"))
        .filter((file) => file.endsWith(".js") || file === "package.json")
        .map((file) => [
          `node_modules/effect/${file}`,
          file === "package.json" ? readFileSync(join(installed, "effect", file), "utf8") : "",
        ]),
    ),
  );
  const pageVendor: PageVendorSet = {
    versions,
    apps: "local",
    css: {},
    packages: {
      ...Object.fromEntries(
        pagePackages.map((name) => [
          name,
          { manifest: manifestOf(name), files: walk(join(installed, name)) },
        ]),
      ),
      ...Object.fromEntries(
        Object.entries(options.pagePackages).map(([name, entry]) => [
          name,
          { manifest: entry.manifest, files: ["package.json", ...Object.keys(entry.files)] },
        ]),
      ),
    },
  };
  const readPageChunk = (path: string) => {
    const inside = path.replace(/^node_modules\//u, "");
    for (const [name, entry] of Object.entries(options.pagePackages)) {
      const text = entry.files[inside.slice(name.length + 1)];
      if (inside.startsWith(`${name}/`) && text !== undefined) return Promise.resolve(text);
    }
    const file = join(installed, inside);
    return existsSync(file) && statSync(file).isFile()
      ? Promise.resolve(readFileSync(file, "utf8"))
      : Promise.reject(new Error(`${path} is not in the page vendor set`));
  };
  return buildApp(files, {
    registry: options.registry,
    apps,
    vendor: {
      get: () => Promise.resolve(true),
      shipped: [
        {
          apps: (JSON.parse(apps["package.json"]) as { readonly version: string }).version,
          effect: manifestOf("effect").version,
          key: "local",
          subpaths: [],
          versions: { effect: manifestOf("effect").version },
          entries: vendor.publicEntryPoints(effect, "effect"),
        },
      ],
    },
    pageVendor: () => Promise.resolve(pageVendor),
    readPageChunk,
    pageMode: "files",
  });
};

export const buildSharedVendorSet = async (
  files: Readonly<Record<string, string>>,
  specifiers: ReadonlyArray<string>,
) => {
  const { vendor } = await newFormatBuilder();
  const { InMemoryFileSystem } = await import("@cloudflare/worker-bundler");
  return vendor.buildVendor(new InMemoryFileSystem({ ...files }), specifiers);
};
