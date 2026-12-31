import { PAGE_API_DOCS } from "../contracts/page-vendor.ts";
import { createApp, installDependencies, InMemoryFileSystem } from "@cloudflare/worker-bundler";
import { packageImports } from "@executor-js/sdk/package-imports";
import { compileUiTailwind, type UiBuildFile } from "@executor-js/sdk/ui-build";
import { Effect } from "effect";
import type { Plugin, PluginBuild } from "esbuild";
import { CompiledFileTooLarge, compiledFileSize } from "./compiled-file-size.ts";
import { parse, serialize, type DefaultTreeAdapterMap } from "parse5";
import tailwind from "tailwindcss/package.json" with { type: "json" };

type Element = DefaultTreeAdapterMap["element"];

export interface BuiltInPageFile {
  readonly path: string;
  readonly base64: string;
}

export interface PageSurface {
  readonly file: string;
  readonly specifiers: Readonly<
    Record<string, { readonly binding: string; readonly names: ReadonlyArray<string> }>
  >;
}

export interface PageVendorSet {
  readonly versions: Readonly<Record<string, string>>;
  readonly apps: string;
  readonly css: Readonly<Record<string, string>>;
  readonly packages: Readonly<
    Record<string, { readonly manifest: unknown; readonly files: ReadonlyArray<string> }>
  >;
  readonly surface?: PageSurface | undefined;
}

export class OutsidePageSurface extends Error {
  override readonly name = "OutsidePageSurface";
}

const SURFACE_PACKAGES = /^(?:effect|@effect\/[^/]+|apps|react|react-dom|scheduler)(?:\/|$)/u;

const SURFACE_STYLESHEETS = new Set(["apps/theme.css"]);

const COVERED_FILE = new RegExp(
  "(?:^|/)node_modules/(effect|@effect/[^/]+|apps|react|react-dom|scheduler)/",
);

const surfaceRefusal = (imported: string) =>
  `The page imports ${imported}, which the page surface this Executor builds pages against does not have. "What a page may import" in the app-authoring skill's page section lists what it has. Use those, or build ui/ yourself and deploy ui/dist/.`;

const bundled = <A>(work: Promise<A>, surface: PageSurface | undefined) =>
  surface === undefined
    ? work
    : work.catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const missing = [
          ...message.matchAll(
            /No matching export in "page-surface:([^"]+)" for import "([^"]+)"/gu,
          ),
        ].map((found) => `${found[2]} from ${found[1]}`);
        if (missing.length > 0)
          throw new OutsidePageSurface(surfaceRefusal([...new Set(missing)].join(", ")));
        const refused =
          /The page imports [^\n]*? which the page surface this Executor builds pages against does not have\.[^\n]*/u.exec(
            message,
          )?.[0];
        if (refused !== undefined) throw new OutsidePageSurface(refused);
        throw error;
      });

const surfaceFacade = (surface: PageSurface, specifier: string) => {
  const entry = surface.specifiers[specifier];
  if (entry === undefined) return "";
  const url = `/${ASSETS}${surface.file.split("/").pop() ?? surface.file}`;
  const named = entry.names.filter((name) => name !== "default");
  return [
    `import { ${entry.binding} as surface } from ${JSON.stringify(url)};`,
    ...named.map((name, at) => `const v${at} = surface[${JSON.stringify(name)}];`),
    `export { ${named.map((name, at) => `v${at} as ${name}`).join(", ")} };`,
    ...(entry.names.includes("default") ? ["export default surface.default;"] : []),
  ].join("\n");
};

export interface BuiltInPage {
  readonly files: ReadonlyArray<BuiltInPageFile>;
  readonly buildMs: number;
}

const DOCUMENTS = ["index.html", "menubar.html"] as const;
const SERVER_MODULE = /^(?:index\.ts|server\/|migrations\/)/u;
const ASSETS = "assets/";
const OUT = "/executor-page/";
const AUTHORED_SCAN = "\0authored/";

export { takesBuiltInBuild } from "../contracts/page-route.ts";

export const elements = (node: DefaultTreeAdapterMap["node"]): Array<Element> => [
  ...("tagName" in node ? [node] : []),
  ...("childNodes" in node ? node.childNodes.flatMap(elements) : []),
];

export const attribute = (element: Element, name: string) =>
  element.attrs.find((each) => each.name === name)?.value;

const local = (value: string) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/iu.test(value);

const sourcePath = (document: string, value: string) => {
  const url = new URL(
    value.startsWith("/") ? `/ui${value}` : value,
    `https://page.invalid/ui/${document}`,
  );
  return url.origin === "https://page.invalid" && url.pathname.startsWith("/ui/")
    ? decodeURIComponent(url.pathname.slice(1))
    : undefined;
};

interface Planned {
  readonly document: string;
  readonly tree: DefaultTreeAdapterMap["document"];
  readonly html: string;
  readonly entries: ReadonlyArray<{
    readonly element: Element;
    readonly name: string;
    readonly source: string;
  }>;
  readonly inline: ReadonlyArray<{ readonly source: string; readonly code: string }>;
}

const INLINE_PREFIX = "ui/__executor_inline_";

const textOf = (element: Element) =>
  element.childNodes
    .map((node) => ("value" in node && typeof node.value === "string" ? node.value : ""))
    .join("");

const VIEWPORT = "width=device-width, initial-scale=1";

const completeDocument = (tree: DefaultTreeAdapterMap["document"]) => {
  if (!tree.childNodes.some((node) => node.nodeName === "#documentType")) {
    tree.childNodes.unshift({
      nodeName: "#documentType",
      name: "html",
      publicId: "",
      systemId: "",
      parentNode: tree,
    });
  }
  const all = elements(tree);
  const head = all.find((element) => element.tagName === "head");
  const sized = all.some(
    (element) =>
      element.tagName === "meta" && attribute(element, "name")?.toLowerCase() === "viewport",
  );
  if (head !== undefined && !sized)
    head.childNodes.unshift({
      nodeName: "meta",
      tagName: "meta",
      attrs: [
        { name: "name", value: "viewport" },
        { name: "content", value: VIEWPORT },
      ],
      namespaceURI: head.namespaceURI,
      childNodes: [],
      parentNode: head,
    });
};

export const plan = (files: Readonly<Record<string, string>>) => {
  const planned: Array<Planned> = [];
  for (const document of DOCUMENTS) {
    const html = files[`ui/${document}`];
    if (html === undefined) continue;
    const tree = parse(html);
    completeDocument(tree);
    const entries: Array<{ element: Element; name: string; source: string }> = [];
    const inline: Array<{ source: string; code: string }> = [];
    for (const element of elements(tree)) {
      if (
        element.tagName === "script" &&
        attribute(element, "type")?.toLowerCase() === "module" &&
        attribute(element, "src") === undefined
      ) {
        const code = textOf(element);
        if (code.trim() === "") continue;
        const source = `${INLINE_PREFIX}${document.replace(/\.html$/u, "")}_${inline.length + 1}.js`;
        if (files[source] !== undefined)
          throw new Error(
            `ui/${document} has an inline module, and ${source} is already a file of the app.`,
          );
        inline.push({ source, code });
        entries.push({ element, name: "src", source });
        continue;
      }
      const name =
        element.tagName === "script" && attribute(element, "type")?.toLowerCase() === "module"
          ? "src"
          : element.tagName === "link" && attribute(element, "rel") === "stylesheet"
            ? "href"
            : undefined;
      const value = name === undefined ? undefined : attribute(element, name);
      if (name === undefined || value === undefined || !local(value)) continue;
      const source = sourcePath(document, value);
      if (source === undefined || files[source] === undefined)
        throw new Error(
          `ui/${document} loads ${value}, which is not a file of the app's ui/ folder.`,
        );
      entries.push({ element, name, source });
    }
    planned.push({ document, tree, html, entries, inline });
  }
  return planned;
};

type Exports = string | null | ReadonlyArray<Exports> | { readonly [key: string]: Exports };

const conditional = (
  target: Exports | undefined,
  conditions: ReadonlyArray<string>,
): string | undefined => {
  if (target === undefined || target === null) return undefined;
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    for (const each of target) {
      const found = conditional(each, conditions);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  for (const [key, value] of Object.entries(target as Record<string, Exports>))
    if (key === "default" || conditions.includes(key)) {
      const found = conditional(value, conditions);
      if (found !== undefined) return found;
    }
  return undefined;
};

const exported = (exports: Exports, subpath: string, conditions: ReadonlyArray<string>) => {
  if (typeof exports === "string" || Array.isArray(exports))
    return subpath === "." ? conditional(exports, conditions) : undefined;
  const map = exports as Record<string, Exports>;
  if (!Object.keys(map).some((key) => key.startsWith(".")))
    return subpath === "." ? conditional(exports, conditions) : undefined;
  if (Object.hasOwn(map, subpath)) return conditional(map[subpath], conditions);
  for (const [pattern, value] of Object.entries(map)) {
    const star = pattern.indexOf("*");
    if (star < 0) continue;
    const before = pattern.slice(0, star);
    const after = pattern.slice(star + 1);
    if (!subpath.startsWith(before) || !subpath.endsWith(after)) continue;
    const middle = subpath.slice(before.length, subpath.length - after.length);
    return conditional(value, conditions)?.replaceAll("*", middle);
  }
  return undefined;
};

const joined = (directory: string, relative: string) => {
  const out: Array<string> = [];
  for (const part of `${directory}/${relative}`.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
};

const shippedFiles = (packages: PageVendorSet["packages"]) => {
  const files = new Set<string>();
  for (const [name, entry] of Object.entries(packages))
    for (const file of entry.files) files.add(`node_modules/${name}/${file}`);
  const existing = (path: string) =>
    [path, `${path}.js`, `${path}.json`, `${path}/index.js`].find((each) => files.has(each));
  const packageOf = (specifier: string) => {
    const parts = specifier.split("/");
    const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
    return { name, subpath: `.${specifier.slice(name.length)}` };
  };
  const bare = (specifier: string, conditions: ReadonlyArray<string>) => {
    const { name, subpath } = packageOf(specifier);
    const entry = packages[name];
    if (entry === undefined) return undefined;
    const manifest = (entry.manifest ?? {}) as {
      readonly exports?: Exports;
      readonly main?: string;
      readonly style?: string;
    };
    const target =
      manifest.exports !== undefined
        ? exported(manifest.exports, subpath, conditions)
        : subpath === "."
          ? ((conditions.includes("style") ? manifest.style : undefined) ??
            manifest.main ??
            "index.js")
          : subpath;
    return target === undefined ? undefined : existing(joined(`node_modules/${name}`, target));
  };
  return {
    files,
    existing,
    bare,
    owns: (specifier: string) => packages[packageOf(specifier).name] !== undefined,
  };
};

export const pageManifests =
  (files: InMemoryFileSystem, vendor: PageVendorSet | undefined) =>
  (path: string): string | null => {
    const name = /^node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/u.exec(path)?.[1];
    const shipped =
      name === undefined || vendor === undefined || !Object.hasOwn(vendor.packages, name)
        ? undefined
        : vendor.packages[name]?.manifest;
    return shipped === undefined ? files.read(path) : JSON.stringify(shipped);
  };

export const resolveFromPageVendor = (
  build: PluginBuild,
  vendor: PageVendorSet,
  readChunk: (path: string) => Promise<string>,
) => {
  const shipped = shippedFiles(vendor.packages);
  const loader = (path: string) =>
    path.endsWith(".css")
      ? ("css" as const)
      : path.endsWith(".json")
        ? ("json" as const)
        : ("js" as const);
  const shippedPath = (path: string) => shipped.files.has(path);
  build.onResolve({ filter: /^[^./]/ }, (args) => {
    if (!shipped.owns(args.path)) return undefined;
    const path = shipped.bare(
      args.path,
      args.kind === "import-rule" ? ["style", "browser"] : ["import", "browser"],
    );
    if (path === undefined)
      return {
        errors: [
          { text: `${args.path} is not a file of the page vendor set this Executor ships.` },
        ],
      };
    return { path, namespace: "virtual" };
  });
  build.onResolve({ filter: /^\.\.?\//, namespace: "virtual" }, (args) => {
    if (!shippedPath(args.importer)) return undefined;
    const docs = joined(args.resolveDir, args.path);
    if (PAGE_API_DOCS.includes(docs)) return { path: docs, namespace: "page-api-docs" };
    const path = shipped.existing(docs);
    if (path === undefined)
      return {
        errors: [{ text: `${args.path} from ${args.importer} is not in the page vendor set.` }],
      };
    return { path, namespace: "virtual" };
  });
  build.onLoad({ filter: /.*/, namespace: "page-api-docs" }, () => ({
    contents: "export {};\n",
    loader: "js",
  }));
  build.onLoad({ filter: /.*/, namespace: "virtual" }, async (args) => {
    if (!shippedPath(args.path)) return undefined;
    const slash = args.path.lastIndexOf("/");
    return {
      contents: await readChunk(args.path),
      loader: loader(args.path),
      resolveDir: slash >= 0 ? args.path.slice(0, slash) : "",
    };
  });
};

const browserPlugin = (
  vendor: PageVendorSet | undefined,
  surface: PageSurface | undefined,
  readChunk: (path: string) => Promise<string>,
  entries: ReadonlySet<string>,
  withTailwind: () => Promise<void>,
  collect: (
    outputs: ReadonlyArray<UiBuildFile>,
    entryOutputs: ReadonlyMap<string, { readonly js: string; readonly css?: string }>,
  ) => void,
): Plugin => ({
  name: "executor-built-in-page",
  setup(build) {
    const points = build.initialOptions.entryPoints;
    const first = Array.isArray(points) ? points[0] : undefined;
    if (typeof first !== "string" || !entries.has(first.replace(/^virtual:/u, ""))) return;
    delete build.initialOptions.outfile;
    Object.assign(build.initialOptions, {
      outdir: OUT,
      entryNames: `${ASSETS}[name]-[hash]`,
      chunkNames: `${ASSETS}[name]-[hash]`,
      assetNames: `${ASSETS}[name]-[hash]`,
      splitting: true,
      format: "esm",
      metafile: true,
      minify: true,
      conditions: ["browser"],
      platform: "browser",
      jsx: "automatic",
      loader: { ".svg": "file", ".woff2": "file", ".woff": "file", ".png": "file" },
      define: { "process.env.NODE_ENV": '"production"' },
    });
    if (surface !== undefined) {
      const url = `/${ASSETS}${surface.file.split("/").pop() ?? surface.file}`;
      build.onResolve({ filter: new RegExp("^/assets/surface-") }, (args) =>
        args.path === url ? { path: url, external: true } : undefined,
      );
      const resolving = new Set<string>();
      const through = (importer: string) =>
        importer.includes("node_modules/") ? ` (through ${importer})` : "";
      build.onResolve({ filter: new RegExp(".*") }, async (args) => {
        const key = `${args.kind}\0${args.namespace}\0${args.importer}\0${args.resolveDir}\0${args.path}`;
        if (resolving.has(key)) return undefined;
        if (args.namespace === "page-surface" || args.path === url) return undefined;
        const css = args.kind === "import-rule" || args.path.endsWith(".css");
        const bare = /^[^./]/u.test(args.path);
        if (bare && !css && surface.specifiers[args.path] !== undefined)
          return { path: args.path, namespace: "page-surface" };
        if (bare && SURFACE_PACKAGES.test(args.path) && !SURFACE_STYLESHEETS.has(args.path))
          return { errors: [{ text: surfaceRefusal(`${args.path}${through(args.importer)}`) }] };
        resolving.add(key);
        const resolved = await build
          .resolve(args.path, {
            kind: args.kind,
            importer: args.importer,
            namespace: args.namespace,
            resolveDir: args.resolveDir,
            pluginData: args.pluginData,
            with: args.with,
          })
          .finally(() => resolving.delete(key));
        if (resolved.errors.length > 0) return { errors: resolved.errors };
        const reached = COVERED_FILE.exec(resolved.path)?.[1];
        if (reached !== undefined && !(css && SURFACE_STYLESHEETS.has(args.path)))
          return {
            errors: [
              {
                text: surfaceRefusal(`${args.path}, a file of ${reached}${through(args.importer)}`),
              },
            ],
          };
        return {
          path: resolved.path,
          namespace: resolved.namespace,
          external: resolved.external,
          sideEffects: resolved.sideEffects,
          suffix: resolved.suffix,
          pluginData: resolved.pluginData,
        };
      });
      build.onLoad({ filter: new RegExp(".*"), namespace: "page-surface" }, (args) => ({
        contents: surfaceFacade(surface, args.path),
        loader: "js",
      }));
    } else if (vendor !== undefined) resolveFromPageVendor(build, vendor, readChunk);
    build.onResolve({ filter: /^tailwindcss(?:\/|$)/ }, async (args) => {
      if (args.kind === "import-rule") await withTailwind();
      return undefined;
    });
    build.onResolve({ filter: /.*/ }, (args) => {
      if (args.path.startsWith("node:") || args.path.startsWith("cloudflare:"))
        return {
          errors: [
            {
              text: `The page imports ${args.path}, which only the app's server code can use.`,
            },
          ],
        };
      return undefined;
    });
    build.onLoad({ filter: /.*/ }, (args) => {
      const path = args.path.replace(/^\/+/u, "");
      return SERVER_MODULE.test(path)
        ? {
            errors: [
              {
                text: `The page imports ${path}, the app's server code. A page may import shared files such as api.ts, not the server itself.`,
              },
            ],
          }
        : undefined;
    });
    build.onEnd((result) => {
      if (
        result.errors.length > 0 ||
        result.outputFiles === undefined ||
        result.metafile === undefined
      )
        return;
      const relative = (file: string) => {
        const resolved = `/${file}`.replace(/\/(?:\.\.?\/)+/gu, "/").replace(/\/{2,}/gu, "/");
        return resolved.startsWith(OUT) ? resolved.slice(OUT.length) : undefined;
      };
      const outputs: Array<UiBuildFile> = [];
      for (const file of result.outputFiles) {
        const path = relative(file.path);
        if (path === undefined || path.endsWith(".map")) continue;
        outputs.push({ path, contentType: contentTypeOf(path), body: file.contents });
      }
      const entryOutputs = new Map<string, { js: string; css?: string }>();
      for (const [file, meta] of Object.entries(result.metafile.outputs)) {
        if (meta.entryPoint === undefined) continue;
        const source = meta.entryPoint.replace(/^virtual:/u, "").replace(/^\/+/u, "");
        const js = relative(file);
        const css = meta.cssBundle === undefined ? undefined : relative(meta.cssBundle);
        if (js !== undefined)
          entryOutputs.set(source, { js, ...(css === undefined ? {} : { css }) });
      }
      collect(outputs, entryOutputs);
    });
  },
});

export const contentTypeOf = (path: string) =>
  path.endsWith(".js")
    ? "text/javascript"
    : path.endsWith(".css")
      ? "text/css"
      : path.endsWith(".html")
        ? "text/html"
        : "application/octet-stream";

export const base64 = (bytes: Uint8Array) => {
  let text = "";
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
};

export const buildBuiltInPage = async (
  server: InMemoryFileSystem,
  files: Readonly<Record<string, string>>,
  options: {
    readonly registry: string;
    readonly effectVersion: string;
    readonly effectInstalled: boolean;
    readonly vendor?: PageVendorSet | undefined;
    readonly readChunk?: ((path: string) => Promise<string>) | undefined;
    readonly surface?: boolean | undefined;
  },
): Promise<BuiltInPage> => {
  const started = Date.now();
  const planned = plan(files);
  const entries = [
    ...new Set(planned.flatMap((each) => each.entries.map((entry) => entry.source))),
  ];
  const page = server;
  for (const each of planned)
    for (const inline of each.inline) page.write(inline.source, inline.code);
  const vendor = options.vendor;
  const surfaceInUse = options.surface === true ? vendor?.surface : undefined;
  if (options.surface === true && surfaceInUse === undefined)
    throw new OutsidePageSurface("This Executor's page vendor set has no page surface.");
  if (!options.effectInstalled || vendor !== undefined)
    for (const path of page.list("node_modules/effect/")) page.delete(path);
  if (vendor !== undefined)
    for (const name of [
      ...Object.keys(vendor.versions),
      ...(Object.hasOwn(vendor.versions, "react-dom") ? ["scheduler"] : []),
    ])
      for (const path of page.list(`node_modules/${name}/`)) page.delete(path);
  const install = async (name: string, version: string, transitive: boolean) => {
    const installed = await installDependencies(
      {
        read: (path) =>
          path === "package.json"
            ? JSON.stringify({ dependencies: { [name]: version } })
            : page.read(path),
        write: (path, value) => page.write(path, value),
        delete: (path) => page.delete(path),
        list: (prefix) => page.list(prefix),
        flush: () => page.flush(),
      },
      { transitive, ...(options.registry === "" ? {} : { registry: options.registry }) },
    );
    if (installed.warnings.length > 0) throw new Error(installed.warnings.join("\n"));
  };
  if (!options.effectInstalled && vendor === undefined)
    await install("effect", options.effectVersion, true);
  let tailwindReady: Promise<void> | undefined;
  const withTailwind = () =>
    (tailwindReady ??=
      page.read("node_modules/tailwindcss/package.json") !== null
        ? Promise.resolve()
        : vendor !== undefined
          ? Promise.resolve(
              Object.entries(vendor.css).forEach(([path, content]) => page.write(path, content)),
            )
          : install("tailwindcss", tailwind.version, false));
  const server_entry = "__executor_page_server.ts";
  page.write(server_entry, "export default {};\n");
  let outputs: ReadonlyArray<UiBuildFile> = [];
  let collected = false;
  let entryOutputs: ReadonlyMap<string, { readonly js: string; readonly css?: string }> = new Map();
  const ownFileSize = compiledFileSize(page);
  if (entries.length > 0)
    await bundled(
      createApp({
        files: page,
        installDependencies: false,
        server: server_entry,
        client: entries,
        jsx: "automatic",
        minify: true,
        __dangerouslyUseEsBuildPluginsDoNotUseOrYouWillBeFired: [
          ownFileSize.plugin,
          packageImports(pageManifests(page, surfaceInUse === undefined ? vendor : undefined)),
          browserPlugin(
            vendor,
            surfaceInUse,
            options.readChunk ??
              ((path) =>
                Promise.reject(
                  new Error(
                    `${path}: this host gives the page build no way to read its page vendor set`,
                  ),
                )),
            new Set(entries),
            withTailwind,
            (found, map) => {
              outputs = found;
              entryOutputs = map;
              collected = true;
            },
          ),
        ],
      }),
      surfaceInUse,
    ).catch((error: unknown) => {
      const tooLarge = ownFileSize.tooLarge();
      throw tooLarge === undefined ? error : new CompiledFileTooLarge(tooLarge);
    });
  if (entries.length > 0 && !collected)
    throw new Error(`The page's build never reached its entry points (${entries.join(", ")}).`);
  if (entries.length > 0 && entryOutputs.size === 0)
    throw new Error(
      `The page's build wrote ${outputs.map((file) => file.path).join(", ") || "nothing"} but no output for its entry points (${entries.join(", ")}).`,
    );
  const authored = Object.entries(files)
    .filter(([path]) => /\.[cm]?[jt]sx?$/u.test(path) && !SERVER_MODULE.test(path))
    .map(([path, text]): UiBuildFile => ({
      path: `${AUTHORED_SCAN}${path}`,
      contentType: "text/javascript",
      body: new TextEncoder().encode(text),
    }));
  const styled = await Effect.runPromise(
    compileUiTailwind(
      [...outputs.filter((file) => file.contentType === "text/css"), ...authored],
      planned.map((each) => each.html).join("\n"),
      Effect.tryPromise(() => import("tailwindcss-iso/oxide.wasm")).pipe(
        Effect.map((module) => module.default),
      ),
    ),
  );
  const surfaceFile =
    surfaceInUse === undefined
      ? []
      : [
          {
            path: `${ASSETS}${surfaceInUse.file.split("/").pop() ?? surfaceInUse.file}`,
            base64: base64(
              new TextEncoder().encode(
                await (
                  options.readChunk ??
                  ((path: string) =>
                    Promise.reject(new Error(`${path}: this host cannot read its page surface`)))
                )(surfaceInUse.file),
              ),
            ),
          },
        ];
  const compiled = [
    ...outputs.filter((file) => file.contentType !== "text/css"),
    ...styled.filter((file) => !file.path.startsWith(AUTHORED_SCAN)),
  ];
  const renamed = new Map<string, string>();
  for (const file of compiled) {
    if (!file.path.endsWith(".css")) continue;
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(file.body)));
    const hash = Array.from(digest.subarray(0, 4), (byte) => byte.toString(16).padStart(2, "0"))
      .join("")
      .toUpperCase();
    renamed.set(file.path, file.path.replace(/(?:-[A-Z0-9]+)?\.css$/u, `-${hash}.css`));
  }
  const named = (path: string) => renamed.get(path) ?? path;
  const result: Array<BuiltInPageFile> = [
    ...compiled.map((file) => ({
      path: named(file.path),
      base64: base64(file.body),
    })),
    ...surfaceFile,
  ];
  for (const each of planned) {
    for (const entry of each.entries) {
      const output = entryOutputs.get(entry.source);
      if (output === undefined) continue;
      const built = {
        js: named(output.js),
        ...(output.css === undefined ? {} : { css: named(output.css) }),
      };
      const existing = entry.element.attrs.find((item) => item.name === entry.name);
      const target = existing ?? { name: entry.name, value: "" };
      if (existing === undefined) {
        entry.element.attrs.push(target);
        entry.element.childNodes = [];
      }
      const stylesheet = entry.source.endsWith(".css");
      target.value = `/${stylesheet ? (built.css ?? built.js) : built.js}`;
      if (!stylesheet && built.css !== undefined) {
        const head = elements(each.tree).find((element) => element.tagName === "head");
        head?.childNodes.push({
          nodeName: "link",
          tagName: "link",
          attrs: [
            { name: "rel", value: "stylesheet" },
            { name: "href", value: `/${built.css}` },
          ],
          namespaceURI: "http://www.w3.org/1999/xhtml" as Element["namespaceURI"],
          childNodes: [],
          parentNode: head,
        } as Element);
      }
    }
    const preload = surfaceFile[0];
    const documentHead = elements(each.tree).find((element) => element.tagName === "head");
    if (preload !== undefined && each.entries.some((entry) => !entry.source.endsWith(".css")))
      documentHead?.childNodes.push({
        nodeName: "link",
        tagName: "link",
        attrs: [
          { name: "rel", value: "modulepreload" },
          { name: "href", value: `/${preload.path}` },
        ],
        namespaceURI: "http://www.w3.org/1999/xhtml" as Element["namespaceURI"],
        childNodes: [],
        parentNode: documentHead,
      } as Element);
    result.push({
      path: each.document,
      base64: base64(new TextEncoder().encode(serialize(each.tree))),
    });
  }
  for (const [path, content] of Object.entries(files))
    if (path.startsWith("ui/public/"))
      result.push({
        path: path.slice("ui/public/".length),
        base64: base64(new TextEncoder().encode(content)),
      });
  if (files["ui/icon.svg"] !== undefined)
    result.push({
      path: "icon.svg",
      base64: base64(new TextEncoder().encode(files["ui/icon.svg"])),
    });
  return {
    files: result,
    buildMs: Date.now() - started,
  };
};
