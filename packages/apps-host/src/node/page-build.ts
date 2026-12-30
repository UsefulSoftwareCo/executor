import { Context, Effect, Layer, Schema } from "effect";
import { builtPageSourcePrefix, publicFileLimits } from "@executor-js/sdk/core";

export type PageSource = Readonly<Record<string, string | Uint8Array>>;

export interface PageFile {
  readonly path: string;
  readonly size: number;
  readonly read: Effect.Effect<Uint8Array, PageBuildFailed>;
}

export const pageFileOf = (path: string, bytes: Uint8Array): PageFile => ({
  path,
  size: bytes.byteLength,
  read: Effect.succeed(bytes),
});

export interface BuiltPage {
  readonly files: ReadonlyArray<PageFile>;
  readonly menubar: boolean;
  readonly icon: string | null;
  readonly warnings: ReadonlyArray<string>;
  readonly builtBy: "host" | "prebuilt";
  readonly installMs: number;
  readonly buildMs: number;
  readonly contentAddressed: ReadonlyArray<string>;
}

export class PageBuildFailed extends Schema.TaggedError<PageBuildFailed>()("PageBuildFailed", {
  stage: Schema.Literals(["source", "install", "build", "output"]),
  message: Schema.String,
}) {}

export interface PageNotBuilt {
  readonly builtBy: "none";
  readonly message: string;
}

export class PageBuilder extends Context.Service<
  PageBuilder,
  {
    readonly build: (
      source: PageSource,
    ) => Effect.Effect<BuiltPage | PageNotBuilt, PageBuildFailed>;
  }
>()("@executor-js/apps-host/PageBuilder") {}

export const PAGE_ENTRY = "ui/index.html";
export const PREBUILT_DIRECTORY = builtPageSourcePrefix;
export const PAGE_LIMITS = {
  files: publicFileLimits.files,
  fileBytes: publicFileLimits.fileBytes,
  totalBytes: publicFileLimits.bytes,
};

export const pageNotBuiltBecause = (why: string) =>
  `The app's page (ui/) was not built: ${why}. Deploy with executor apps deploy --files, which builds ui/ with your own Vite and uploads the result, or run vite build in ui/ yourself so ui/dist/index.html is part of what you deploy.`;

export const PAGE_NOT_BUILT = pageNotBuiltBecause("this Executor does not run an app's build");

export const PAGE_NOT_BUILT_ON_WINDOWS = pageNotBuiltBecause(
  "Executor does not build an app's page on Windows",
);

export const noPageBuilderBecause = (message: string): Layer.Layer<PageBuilder> =>
  Layer.succeed(PageBuilder, {
    build: () => Effect.succeed({ builtBy: "none", message } satisfies PageNotBuilt),
  });

export const noPageBuilder: Layer.Layer<PageBuilder> = noPageBuilderBecause(PAGE_NOT_BUILT);

const ICONS = ["icon.svg"];

export const hasPage = (source: PageSource) =>
  source[PAGE_ENTRY] !== undefined ||
  Object.keys(source).some((path) => path.startsWith(PREBUILT_DIRECTORY));

export const bytesOfPageFile = (content: string | Uint8Array) =>
  typeof content === "string" ? new TextEncoder().encode(content) : content;

const isPageDocument = (file: string) => /\.html?$/iu.test(file);

export const describeBuiltPage = (
  files: ReadonlyArray<PageFile>,
  source: PageSource,
  timing: Pick<BuiltPage, "builtBy" | "installMs" | "buildMs">,
  contentAddressed: ReadonlyArray<string> = [],
): Effect.Effect<BuiltPage, PageBuildFailed> => {
  const paths = new Set(files.map((file) => file.path));
  const twice = files.find(
    (file, at) => files.findIndex((other) => other.path === file.path) !== at,
  );
  if (twice !== undefined)
    return Effect.fail(
      new PageBuildFailed({
        stage: "output",
        message: `The page has two files at ${twice.path}: a file in ui/public/ (or ui/dist/) has the same path as another of the page's files. Rename one of them.`,
      }),
    );
  if (!paths.has("index.html"))
    return Effect.fail(
      new PageBuildFailed({
        stage: "output",
        message:
          timing.builtBy === "prebuilt"
            ? `${PREBUILT_DIRECTORY} has no index.html: deploy the whole of Vite's output for ui/, with index.html at the top of ${PREBUILT_DIRECTORY}.`
            : "The page's build produced no index.html.",
      }),
    );
  if (files.length > PAGE_LIMITS.files)
    return Effect.fail(
      new PageBuildFailed({
        stage: "output",
        message: `The page has ${files.length} files; the limit is ${PAGE_LIMITS.files}.`,
      }),
    );
  const large = files.find((file) => file.size > PAGE_LIMITS.fileBytes);
  if (large !== undefined)
    return Effect.fail(
      new PageBuildFailed({
        stage: "output",
        message: `The page's ${large.path} is ${large.size} bytes; the limit is ${PAGE_LIMITS.fileBytes}.`,
      }),
    );
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > PAGE_LIMITS.totalBytes)
    return Effect.fail(
      new PageBuildFailed({
        stage: "output",
        message: `The page is ${total} bytes; the limit is ${PAGE_LIMITS.totalBytes}.`,
      }),
    );
  const warnings: Array<string> = [];
  if (source["ui/menubar.html"] !== undefined && !paths.has("menubar.html"))
    warnings.push(
      "ui/menubar.html is not in the build's output: list it as an input in vite.config.ts (build.rollupOptions.input) so the desktop app can open it.",
    );
  return Effect.succeed({
    files,
    menubar: paths.has("menubar.html"),
    icon: ICONS.find((name) => paths.has(name)) ?? null,
    warnings,
    ...timing,
    contentAddressed: contentAddressed.filter(
      (file) => paths.has(file) && file.startsWith("assets/") && !isPageDocument(file),
    ),
  });
};

export const prebuiltPage = (
  source: PageSource,
): Effect.Effect<BuiltPage, PageBuildFailed> | undefined => {
  const files = Object.entries(source).flatMap(([path, content]) =>
    path.startsWith(PREBUILT_DIRECTORY)
      ? [pageFileOf(path.slice(PREBUILT_DIRECTORY.length), bytesOfPageFile(content))]
      : [],
  );
  if (files.length === 0) return undefined;
  return describeBuiltPage(files, source, { builtBy: "prebuilt", installMs: 0, buildMs: 0 });
};

export const buildPage = (
  source: PageSource,
): Effect.Effect<BuiltPage | PageNotBuilt | undefined, PageBuildFailed, PageBuilder> => {
  const prebuilt = prebuiltPage(source);
  if (prebuilt !== undefined) return prebuilt;
  if (source[PAGE_ENTRY] === undefined) return Effect.succeed(undefined);
  return Effect.flatMap(Effect.service(PageBuilder), (builder) => builder.build(source));
};
