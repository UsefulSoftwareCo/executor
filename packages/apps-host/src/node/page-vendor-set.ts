import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type InMemoryFileSystem } from "@cloudflare/worker-bundler";
import { installWithRetries } from "./vendor-install.ts";
import { build, type Plugin } from "esbuild";
import {
  PAGE_API_DOCS,
  PAGE_VENDOR_DIRECTORY,
  PAGE_VENDOR_FILE,
} from "../contracts/page-vendor.ts";
import type { PageSurface, PageVendorSet } from "../worker/page-built-in.ts";

export const PAGE_SURFACE: Readonly<Record<string, ReadonlyArray<string>>> = {
  effect: [
    "absurd",
    "flow",
    "identity",
    "pipe",
    "Array",
    "BigDecimal",
    "BigInt",
    "Boolean",
    "Brand",
    "Cause",
    "Chunk",
    "Clock",
    "Config",
    "Console",
    "Context",
    "Data",
    "DateTime",
    "Duration",
    "Effect",
    "Equal",
    "Equivalence",
    "Exit",
    "Fiber",
    "Filter",
    "Function",
    "Hash",
    "HashMap",
    "HashSet",
    "Iterable",
    "Layer",
    "Match",
    "Number",
    "Option",
    "Order",
    "Predicate",
    "Queue",
    "Random",
    "Record",
    "Redacted",
    "Ref",
    "Result",
    "Schedule",
    "Schema",
    "Scope",
    "Stream",
    "String",
    "Struct",
    "SubscriptionRef",
    "Tuple",
  ],
  "effect/encoding": ["Base64", "Base64Url", "Hex"],
  "effect/http": [
    "Cookies",
    "FetchHttpClient",
    "Headers",
    "HttpBody",
    "HttpClient",
    "HttpClientError",
    "HttpClientRequest",
    "HttpClientResponse",
    "HttpMethod",
    "Url",
    "UrlParams",
  ],
  "effect/http-api": [
    "HttpApi",
    "HttpApiClient",
    "HttpApiEndpoint",
    "HttpApiError",
    "HttpApiGroup",
    "HttpApiMiddleware",
    "HttpApiSchema",
    "HttpApiSecurity",
  ],
  "effect/reactivity": [
    "AsyncResult",
    "Atom",
    "AtomHttpApi",
    "AtomRef",
    "AtomRegistry",
    "AtomRpc",
    "Hydration",
    "Reactivity",
  ],
  "effect/sql": ["SqlClient"],
  "@effect/atom-react": [
    "HydrationBoundary",
    "RegistryContext",
    "RegistryProvider",
    "make",
    "scheduleTask",
    "useAtom",
    "useAtomInitialValues",
    "useAtomMount",
    "useAtomRef",
    "useAtomRefProp",
    "useAtomRefPropValue",
    "useAtomRefresh",
    "useAtomSet",
    "useAtomSubscribe",
    "useAtomSuspense",
    "useAtomValue",
  ],
  "apps/page": [
    "Accounts",
    "Changes",
    "NotSignedIn",
    "PageOrigin",
    "PageRequestFailed",
    "Session",
    "client",
    "dataKey",
    "pageHttpClient",
    "session",
    "withDataKey",
  ],
  "apps/providers/google": ["Gmail"],
  react: [
    "default",
    "Activity",
    "Children",
    "Component",
    "Fragment",
    "Profiler",
    "PureComponent",
    "StrictMode",
    "Suspense",
    "cache",
    "cacheSignal",
    "cloneElement",
    "createContext",
    "createElement",
    "createRef",
    "forwardRef",
    "isValidElement",
    "lazy",
    "memo",
    "startTransition",
    "unstable_useCacheRefresh",
    "use",
    "useActionState",
    "useCallback",
    "useContext",
    "useDebugValue",
    "useDeferredValue",
    "useEffect",
    "useEffectEvent",
    "useId",
    "useImperativeHandle",
    "useInsertionEffect",
    "useLayoutEffect",
    "useMemo",
    "useOptimistic",
    "useReducer",
    "useRef",
    "useState",
    "useSyncExternalStore",
    "useTransition",
    "version",
  ],
  "react/jsx-runtime": ["Fragment", "jsx", "jsxs"],
  "react-dom/client": ["createRoot", "hydrateRoot", "version"],
};

const apiDocsLeftOut: Plugin = {
  name: "page-surface-no-api-docs",
  setup(surface) {
    surface.onResolve(
      { filter: new RegExp("internal/httpApi(?:Scalar|Swagger)\\.js$") },
      (args) => ({
        path: args.path,
        namespace: "page-surface-empty",
      }),
    );
    surface.onLoad({ filter: new RegExp(".*"), namespace: "page-surface-empty" }, () => ({
      contents: "export const html = '';\n",
      loader: "js",
    }));
  },
};

const surfaceSource = () =>
  Object.entries(PAGE_SURFACE)
    .map(([specifier, names], index) => {
      const named = names.filter((name) => name !== "default");
      const lines = [
        ...(named.length === 0
          ? []
          : [
              `import { ${named.map((name, at) => `${name} as s${index}_${at}`).join(", ")} } from ${JSON.stringify(specifier)};`,
            ]),
        ...(names.includes("default")
          ? [`import s${index}_default from ${JSON.stringify(specifier)};`]
          : []),
        `export const s${index} = { ${[
          ...named.map((name, at) => `${JSON.stringify(name)}: s${index}_${at}`),
          ...(names.includes("default") ? [`default: s${index}_default`] : []),
        ].join(", ")} };`,
      ];
      return lines.join("\n");
    })
    .join("\n");

const buildSurface = async (files: InMemoryFileSystem, out: string): Promise<PageSurface> => {
  const work = await mkdtemp(join(tmpdir(), "page-surface-"));
  try {
    for (const path of files.list("node_modules/")) {
      const target = join(work, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, files.readBinary(path) ?? files.read(path) ?? "");
    }
    const apps = join(work, "node_modules", "apps");
    await mkdir(apps, { recursive: true });
    await writeFile(
      join(apps, "package.json"),
      await readFile(join(packageRoot("apps-next"), "package.json"), "utf8"),
    );
    await copyTree(join(packageRoot("apps-next"), "src"), join(apps, "src"));
    const built = await build({
      stdin: { contents: surfaceSource(), resolveDir: work, loader: "js" },
      absWorkingDir: work,
      bundle: true,
      format: "esm",
      platform: "browser",
      conditions: ["browser", "production"],
      minify: true,
      write: false,
      define: { "process.env.NODE_ENV": '"production"' },
      plugins: [apiDocsLeftOut],
      logLevel: "silent",
    });
    const text = built.outputFiles[0]?.contents;
    if (text === undefined || built.outputFiles.length !== 1)
      throw new Error("The page surface did not build to one file");
    const hash = createHash("sha256").update(text).digest("base64url").slice(0, 10);
    const file = `surface/surface-${hash}.js`;
    await mkdir(join(out, "surface"), { recursive: true });
    await writeFile(join(out, file), text);
    return {
      file,
      specifiers: Object.fromEntries(
        Object.entries(PAGE_SURFACE).map(([specifier, names], index) => [
          specifier,
          { binding: `s${index}`, names },
        ]),
      ),
    };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
};

const copyTree = async (from: string, to: string): Promise<void> => {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    if (entry.isDirectory()) await copyTree(source, join(to, entry.name));
    else await writeFile(join(to, entry.name), await readFile(source));
  }
};

const packageRoot = (relativePath: string) =>
  fileURLToPath(new URL(`../../../${relativePath}`, import.meta.url));

const manifestOf = async (relativePath: string) =>
  JSON.parse(await readFile(join(packageRoot(relativePath), "package.json"), "utf8")) as {
    readonly version?: string;
    readonly dependencies?: Record<string, string>;
    readonly devDependencies?: Record<string, string>;
    readonly peerDependencies?: Record<string, string>;
  };

const installed = (dependencies: Record<string, string>, transitive: boolean, registry: string) =>
  installWithRetries(undefined, dependencies, { registry, transitive });

const tailwindCss = async (version: string, registry: string) => {
  const files = await installed({ tailwindcss: version }, false, registry);
  const css: Record<string, string> = {};
  for (const path of files.list("node_modules/tailwindcss/"))
    if (path.endsWith(".css") || path.endsWith("package.json")) css[path] = files.read(path) ?? "";
  return css;
};

const notShipped = (inside: string) =>
  inside.endsWith(".map") ||
  inside.endsWith(".d.ts") ||
  inside.endsWith(".d.mts") ||
  inside.endsWith(".d.cts") ||
  inside.startsWith("src/") ||
  /(?:^|\/)cjs\/[^/]+\.development\.js$/u.test(inside);

export const publishPageVendorSet = async (directory: string, registry: string) => {
  const appsNext = await manifestOf("apps-next");
  const appsHost = await manifestOf("apps-host");
  const versions = {
    react: appsNext.devDependencies?.react,
    "react-dom": appsNext.devDependencies?.["react-dom"],
    effect: appsNext.peerDependencies?.effect,
    "@effect/atom-react": appsNext.devDependencies?.["@effect/atom-react"],
    tailwindcss: appsHost.dependencies?.tailwindcss,
  };
  const missing = Object.entries(versions).filter(([, version]) => version === undefined);
  if (missing.length > 0)
    throw new Error(
      `The page vendor set has no version for ${missing.map(([name]) => name).join(", ")} in apps-next's or apps-host's package.json`,
    );
  const { tailwindcss, ...browser } = versions as Readonly<Record<keyof typeof versions, string>>;
  const files = await installed(browser, true, registry);
  const moved = PAGE_API_DOCS.filter((path) => files.read(path) === null);
  if (moved.length > 0)
    throw new Error(
      `effect ${browser.effect} has no ${moved.join(" or ")}. A built-in page build answers effect's API-documentation bundles as empty modules so it never parses or ships them; set PAGE_API_DOCS in contracts/page-vendor.ts to where this version keeps them.`,
    );
  const out = join(directory, "vendor", PAGE_VENDOR_DIRECTORY);
  await rm(out, { recursive: true, force: true });
  const packages: Record<string, { manifest: unknown; files: Array<string> }> = {};
  for (const path of files.list("node_modules/").sort()) {
    const parts = path.split("/");
    const name = parts[1]?.startsWith("@") === true ? `${parts[1]}/${parts[2]}` : (parts[1] ?? "");
    const inside = path.slice(`node_modules/${name}/`.length);
    if (notShipped(inside) || PAGE_API_DOCS.includes(path)) continue;
    const entry = (packages[name] ??= { manifest: undefined, files: [] });
    if (inside === "package.json") entry.manifest = JSON.parse(files.read(path) ?? "null");
    entry.files.push(inside);
    const target = join(out, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, files.readBinary(path) ?? files.read(path) ?? "");
  }
  const set: PageVendorSet = {
    versions: { ...browser, tailwindcss },
    apps: appsNext.version ?? "unknown",
    css: await tailwindCss(tailwindcss, registry),
    packages,
    surface: await buildSurface(files, out),
  };
  await writeFile(join(directory, "vendor", PAGE_VENDOR_FILE), JSON.stringify(set));
  return {
    packages: Object.keys(packages).length,
    files: Object.values(packages).reduce((sum, each) => sum + each.files.length, 0),
  };
};
