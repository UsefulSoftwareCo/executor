import { createApp, type InMemoryFileSystem } from "@cloudflare/worker-bundler";
import { packageImports } from "@executor-js/sdk/package-imports";
import { compileUiTailwind, type UiBuildFile } from "@executor-js/sdk/ui-build";
import { Effect } from "effect";
import type { Plugin } from "esbuild";
import { serialize, type DefaultTreeAdapterMap } from "parse5";
import {
  PREVIEW_BOOT,
  PREVIEW_CSP,
  PREVIEW_FILES,
  PREVIEW_SQLITE_PATH,
  previewBootSource,
} from "../../../apps-next/src/preview/entry.ts";
import {
  attribute,
  base64,
  elements,
  pageManifests,
  plan,
  resolveFromPageVendor,
  type BuiltInPageFile,
  type PageVendorSet,
} from "./page-built-in.ts";

type Element = DefaultTreeAdapterMap["element"];
type ParentNode = DefaultTreeAdapterMap["parentNode"];

export const PREVIEW_BYTES = 8 * 1024 * 1024;

export interface BuiltPreview {
  readonly files: ReadonlyArray<BuiltInPageFile>;
  readonly buildMs: number;
}

const ENTRY = "__executor_preview_entry.ts";
const PREVIEW_LOADERS = {
  ".svg": "dataurl",
  ".png": "dataurl",
  ".jpg": "dataurl",
  ".webp": "dataurl",
  ".woff": "dataurl",
  ".woff2": "dataurl",
  ".sql": "text",
  ".md": "text",
} as const;
const SERVER = "__executor_preview_server.ts";
const OUT = "/executor-preview/";
const AUTHORED_SCAN = "\0authored/";

const element = (
  tagName: string,
  attrs: ReadonlyArray<readonly [string, string]>,
  parentNode: ParentNode,
): Element =>
  ({
    nodeName: tagName,
    tagName,
    attrs: attrs.map(([name, value]) => ({ name, value })),
    namespaceURI: "http://www.w3.org/1999/xhtml" as Element["namespaceURI"],
    childNodes: [],
    parentNode,
  }) as unknown as Element;

const detach = (node: Element) => {
  const parent = node.parentNode;
  if (parent !== null) parent.childNodes = parent.childNodes.filter((child) => child !== node);
};

const previewPlugin = (
  vendor: PageVendorSet,
  readChunk: (path: string) => Promise<string>,
  withTailwind: () => Promise<void>,
  collect: (outputs: ReadonlyArray<UiBuildFile>) => void,
): Plugin => ({
  name: "executor-preview",
  setup(build) {
    const points = build.initialOptions.entryPoints;
    const first = Array.isArray(points) ? points[0] : undefined;
    if (typeof first !== "string" || first.replace(/^virtual:/u, "").replace(/^\/+/u, "") !== ENTRY)
      return;
    delete build.initialOptions.outfile;
    Object.assign(build.initialOptions, {
      outdir: OUT,
      entryNames: "preview",
      assetNames: "preview-[hash]",
      splitting: false,
      format: "iife",
      metafile: true,
      minify: true,
      conditions: ["browser"],
      platform: "browser",
      jsx: "automatic",
      loader: PREVIEW_LOADERS,
      define: { "process.env.NODE_ENV": '"production"' },
    });
    resolveFromPageVendor(build, vendor, readChunk);
    build.onResolve({ filter: /^tailwindcss(?:\/|$)/ }, async (args) => {
      if (args.kind === "import-rule") await withTailwind();
      return undefined;
    });
    build.onResolve({ filter: /^(?:node|cloudflare):/ }, (args) => ({
      errors: [
        {
          text: `${args.importer} imports ${args.path}, which a browser cannot run, so the app has no preview.`,
        },
      ],
    }));
    build.onEnd((result) => {
      if (result.errors.length > 0 || result.outputFiles === undefined) return;
      const outputs: Array<UiBuildFile> = [];
      for (const file of result.outputFiles) {
        const path = `/${file.path}`.replace(/\/{2,}/gu, "/");
        if (!path.startsWith(OUT) || path.endsWith(".map")) continue;
        const name = path.slice(OUT.length);
        outputs.push({
          path: name,
          contentType: name.endsWith(".css") ? "text/css" : "text/javascript",
          body: file.contents,
        });
      }
      collect(outputs);
    });
  },
});

const previewDocument = (files: Readonly<Record<string, string>>, stylesheet: boolean): string => {
  const planned = plan(files).find((each) => each.document === "index.html");
  if (planned === undefined) throw new Error("The preview needs the page's ui/index.html.");
  const tree = planned.tree;
  for (const entry of planned.entries) detach(entry.element);
  const all = elements(tree);
  for (const found of all) {
    const rel = attribute(found, "rel")?.toLowerCase() ?? "";
    const httpEquiv = attribute(found, "http-equiv")?.toLowerCase();
    if (
      found.tagName === "base" ||
      (found.tagName === "meta" && httpEquiv === "content-security-policy") ||
      (found.tagName === "link" && /\b(?:icon|manifest|preload|modulepreload)\b/u.test(rel))
    )
      detach(found);
  }
  const head = elements(tree).find((found) => found.tagName === "head");
  if (head === undefined) throw new Error("The page's ui/index.html has no <head>.");
  const added: Array<Element> = [
    element(
      "meta",
      [
        ["http-equiv", "Content-Security-Policy"],
        ["content", PREVIEW_CSP],
      ],
      head,
    ),
    ...(files["ui/icon.svg"] === undefined
      ? []
      : [
          element(
            "link",
            [
              ["rel", "icon"],
              ["href", PREVIEW_FILES.icon],
              ["type", "image/svg+xml"],
            ],
            head,
          ),
        ]),
    ...(stylesheet
      ? [
          element(
            "link",
            [
              ["rel", "stylesheet"],
              ["href", PREVIEW_FILES.stylesheet],
            ],
            head,
          ),
        ]
      : []),
    element("script", [["src", PREVIEW_SQLITE_PATH]], head),
    element(
      "script",
      [
        ["defer", ""],
        ["src", PREVIEW_FILES.script],
      ],
      head,
    ),
  ];
  head.childNodes = [...added.slice(0, 1), ...head.childNodes, ...added.slice(1)];
  return serialize(tree);
};

const migrationsOf = (files: Readonly<Record<string, string>>) =>
  Object.keys(files).flatMap((path) =>
    path.startsWith("migrations/") && !path.slice("migrations/".length).includes("/")
      ? [path.slice("migrations/".length)]
      : [],
  );

export const buildPreview = async (
  fileSystem: InMemoryFileSystem,
  files: Readonly<Record<string, string>>,
  options: {
    readonly vendor: PageVendorSet;
    readonly readChunk: (path: string) => Promise<string>;
  },
): Promise<BuiltPreview> => {
  const started = Date.now();
  const planned = plan(files).find((each) => each.document === "index.html");
  if (planned === undefined) throw new Error("The preview needs the page's ui/index.html.");
  for (const inline of planned.inline)
    if (fileSystem.read(inline.source) === null) fileSystem.write(inline.source, inline.code);
  const entries = [...new Set(planned.entries.map((entry) => entry.source))];
  fileSystem.write(PREVIEW_BOOT, previewBootSource({ migrations: migrationsOf(files) }));
  fileSystem.write(
    ENTRY,
    [
      `import "./${PREVIEW_BOOT}";`,
      ...entries.map((source) => `import ${JSON.stringify(`./${source}`)};`),
      "",
    ].join("\n"),
  );
  fileSystem.write(SERVER, "export default {};\n");
  let tailwindReady: Promise<void> | undefined;
  const withTailwind = () =>
    (tailwindReady ??=
      fileSystem.read("node_modules/tailwindcss/package.json") !== null
        ? Promise.resolve()
        : Promise.resolve(
            Object.entries(options.vendor.css).forEach(([path, content]) =>
              fileSystem.write(path, content),
            ),
          ));
  let outputs: ReadonlyArray<UiBuildFile> | undefined;
  await createApp({
    files: fileSystem,
    installDependencies: false,
    server: SERVER,
    client: [ENTRY],
    jsx: "automatic",
    minify: true,
    loader: PREVIEW_LOADERS,
    __dangerouslyUseEsBuildPluginsDoNotUseOrYouWillBeFired: [
      packageImports(pageManifests(fileSystem, options.vendor)),
      previewPlugin(options.vendor, options.readChunk, withTailwind, (found) => {
        outputs = found;
      }),
    ],
  });
  if (outputs === undefined) throw new Error("The preview's build never reached its entry point.");
  const script = outputs.find((file) => file.path === PREVIEW_FILES.script);
  if (script === undefined)
    throw new Error(
      `The preview's build wrote ${outputs.map((file) => file.path).join(", ") || "nothing"} but no ${PREVIEW_FILES.script}.`,
    );
  const authored = Object.entries(files)
    .filter(([path]) => /\.[cm]?[jt]sx?$/u.test(path) && path.startsWith("ui/"))
    .map(([path, text]): UiBuildFile => ({
      path: `${AUTHORED_SCAN}${path}`,
      contentType: "text/javascript",
      body: new TextEncoder().encode(text),
    }));
  const css = outputs.filter((file) => file.contentType === "text/css");
  const styled =
    css.length === 0
      ? []
      : (
          await Effect.runPromise(
            compileUiTailwind(
              [...css, ...authored],
              files["ui/index.html"] ?? "",
              Effect.tryPromise(() => import("tailwindcss-iso/oxide.wasm")).pipe(
                Effect.map((module) => module.default),
              ),
            ),
          )
        ).filter((file) => !file.path.startsWith(AUTHORED_SCAN) && file.path.endsWith(".css"));
  const stylesheet =
    styled.length === 0
      ? undefined
      : styled.length === 1
        ? styled[0]!.body
        : new TextEncoder().encode(
            styled.map((file) => new TextDecoder().decode(file.body)).join("\n"),
          );
  const html = previewDocument(files, stylesheet !== undefined);
  const htmlBytes = new TextEncoder().encode(html);
  const icon = files["ui/icon.svg"];
  const iconBytes = icon === undefined ? undefined : new TextEncoder().encode(icon);
  const bytes =
    htmlBytes.length + script.body.length + (stylesheet?.length ?? 0) + (iconBytes?.length ?? 0);
  if (bytes > PREVIEW_BYTES)
    throw new Error(
      `The preview is ${Math.round(bytes / 1024)} KB, over the ${PREVIEW_BYTES / 1024 / 1024} MB a preview may be.`,
    );
  const built: Array<BuiltInPageFile> = [
    { path: PREVIEW_FILES.html, base64: base64(htmlBytes) },
    { path: PREVIEW_FILES.script, base64: base64(script.body) },
    ...(stylesheet === undefined
      ? []
      : [{ path: PREVIEW_FILES.stylesheet, base64: base64(stylesheet) }]),
    ...(iconBytes === undefined ? [] : [{ path: PREVIEW_FILES.icon, base64: base64(iconBytes) }]),
  ];
  return { files: built, buildMs: Date.now() - started };
};
