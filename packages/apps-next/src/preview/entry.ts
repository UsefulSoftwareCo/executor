/**
 * What a host builds an app's preview from: the boot module that runs the app and its page in one
 * browser tab, and the policy the preview's page is served under. No runtime imports: callable from
 * Node and from inside workerd.
 */

/**
 * The preview's CSP: blocks outbound fetches, forms, workers, subframes, and remote resources.
 * `wasm-unsafe-eval` lets SQLite compile.
 */
export const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'none'",
  "worker-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/**
 * The same policy as a response header, which also puts the page in an opaque origin, as an
 * `<iframe sandbox="allow-scripts allow-forms">` would, when it is opened on its own.
 */
export const PREVIEW_CSP_HEADER = `${PREVIEW_CSP}; sandbox allow-scripts allow-forms`;

/** Where the shared SQLite script, loaded before the preview's own, leaves its loader. */
export const SQLITE_GLOBAL = "__EXECUTOR_SQLITE3_INIT__";

/** The shared SQLite WASM script every preview page loads before its own. */
export const PREVIEW_SQLITE_PATH = "/_preview/sqlite3.js";

/** The files of a built preview. */
export const PREVIEW_FILES = {
  html: "index.html",
  script: "preview.js",
  stylesheet: "preview.css",
  icon: "_executor/icon.svg",
} as const;

/** The module a preview build starts from, beside the app's `index.ts`. */
export const PREVIEW_BOOT = "__executor_preview_boot.ts";

const migrationFile = /^\d+_[\w-]+\.(?:sql|ts)$/u;

export interface PreviewEntryOptions {
  /** File names in the app's `migrations/` folder. */
  readonly migrations: ReadonlyArray<string>;
  /** Where `apps/preview` resolves from. Default `apps/preview`. */
  readonly previewModule?: string | undefined;
}

/** The boot module: it starts the app in the tab before the page's own module runs. */
export const previewBootSource = (options: PreviewEntryOptions): string => {
  const files = options.migrations.filter((file) => migrationFile.test(file)).sort();
  return [
    `import * as appModule from ${JSON.stringify("./index.ts")}`,
    `import config from ${JSON.stringify("./preview.ts")}`,
    `import { boot } from ${JSON.stringify(options.previewModule ?? "apps/preview")}`,
    ...files.map(
      (file, i) => `import migration${i} from ${JSON.stringify(`./migrations/${file}`)}`,
    ),
    `boot({ app: appModule, config, migrations: { ${files
      .map((file, i) => `${JSON.stringify(file.replace(/\.(?:sql|ts)$/u, ""))}: migration${i}`)
      .join(", ")} } })`,
    "",
  ].join("\n");
};
