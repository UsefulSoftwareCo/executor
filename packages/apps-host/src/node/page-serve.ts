import { appFileCacheSeconds } from "../contracts/limits.ts";
import { createHash } from "node:crypto";
import { Context, Effect, FileSystem, Layer, Option, Path, Schema } from "effect";
import { isPublic } from "../../../apps-next/src/Access.ts";
import { isNavigation } from "../contracts/navigation.ts";
import { unportablePath } from "@executor-js/sdk/core";
import type { BuiltPage, PageBuildFailed, PageFile } from "./page-build.ts";

import {
  HOST_PATH_PREFIX,
  PAGE_HOST_PATHS,
  type PageHostPath,
} from "../contracts/page-host-paths.ts";

export { HOST_PATH_PREFIX, PAGE_HOST_PATHS, type PageHostPath };

export const PageManifestSchema = Schema.Struct({
  files: Schema.Array(Schema.String),
  menubar: Schema.Boolean,
  icon: Schema.NullOr(Schema.String),
  immutable: Schema.optional(Schema.Array(Schema.String)),
});
export type PageManifest = typeof PageManifestSchema.Type;

export const manifestOf = (page: BuiltPage): PageManifest => ({
  files: page.files.map((file) => file.path).sort(),
  menubar: page.menubar,
  icon: page.icon,
  immutable: [...page.contentAddressed].sort(),
});

export type CachePolicy = "immutable" | "revalidate" | "no-store";

export type PageRoute =
  | { readonly kind: "host"; readonly path: PageHostPath; readonly public: boolean }
  | { readonly kind: "reserved" }
  | { readonly kind: "refused"; readonly status: 405 }
  | {
      readonly kind: "file";
      readonly file: string;
      readonly cache: CachePolicy;
      readonly public: boolean;
    }
  | {
      readonly kind: "app";
      readonly fallback: boolean;
      readonly fallbackPublic: boolean;
      readonly public: boolean;
    };

export interface PageRequest {
  readonly method: string;
  readonly pathname: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
}

export const isDocument = (file: string) => contentType(file).startsWith("text/html");

export const cachePolicy = (file: string, contentAddressed: boolean): CachePolicy =>
  isDocument(file) ? "no-store" : contentAddressed ? "immutable" : "revalidate";

const storedName = (pathname: string): string | undefined => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return undefined;
  }
  if (decoded.split("/").some((segment) => segment === ".." || segment === ".")) return undefined;
  return decoded.replace(/^\/+/u, "");
};

const fileFor = (pathname: string, files: ReadonlySet<string>): string | undefined => {
  const relative = storedName(pathname);
  if (relative === undefined) return undefined;
  const candidates =
    relative === "" || relative.endsWith("/") ? [`${relative}index.html`] : [relative];
  return candidates.find((candidate) => files.has(candidate));
};

const documentPaths = (file: string) =>
  file === "index.html"
    ? ["/", "/index.html"]
    : file.endsWith("/index.html")
      ? [`/${file.slice(0, -"index.html".length)}`, `/${file}`]
      : [`/${file}`];

export const isPublicDocument = (publicPaths: ReadonlyArray<string>, file: string) =>
  documentPaths(file).some((path) => isPublic(publicPaths, path));

export const hasPublicPage = (
  page: { readonly files: ReadonlySet<string> } | undefined,
  publicPaths: ReadonlyArray<string>,
) =>
  page !== undefined &&
  [...page.files].some(
    (file) => isDocument(file) && file !== "menubar.html" && isPublicDocument(publicPaths, file),
  );

const isPublicFile = (publicPaths: ReadonlyArray<string>, file: string, pagePublic: boolean) =>
  isPublic(publicPaths, `/${file}`) || (pagePublic && file.startsWith("assets/"));

const referenceAttribute = /\b(?:src|href|srcset)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/giu;

const documentReferences = (text: string) =>
  [...text.matchAll(referenceAttribute)].flatMap((match) => {
    const value = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    return /^srcset/iu.test(match[0])
      ? value.split(",").map((part) => part.trim().split(/\s+/u)[0] ?? "")
      : [value];
  });

const stylesheetReferences = (text: string) => {
  const references: Array<string> = [];
  const opening = /url\(\s*/giu;
  const quoted = /(?:"([^"]*)"|'([^']*)')\s*\)/uy;
  const bare = /([^)\s]*)\s*/uy;
  let unclosedUntil = 0;
  while (opening.exec(text) !== null) {
    quoted.lastIndex = opening.lastIndex;
    const value = quoted.exec(text);
    if (value !== null) {
      references.push((value[1] ?? value[2] ?? "").trim());
      opening.lastIndex = quoted.lastIndex;
      continue;
    }
    if (opening.lastIndex < unclosedUntil) continue;
    bare.lastIndex = opening.lastIndex;
    const word = bare.exec(text)?.[1] ?? "";
    if (text[bare.lastIndex] === ")") {
      references.push(word);
      opening.lastIndex = bare.lastIndex + 1;
    } else unclosedUntil = bare.lastIndex;
  }
  return references;
};

const referencedPaths = (from: string, references: ReadonlyArray<string>) =>
  references.flatMap((reference) => {
    if (reference === "" || reference.startsWith("#")) return [];
    let url: URL;
    try {
      url = new URL(reference, `https://page.invalid/${from}`);
    } catch {
      return [];
    }
    return url.origin === "https://page.invalid" ? [url.pathname] : [];
  });

export interface UnsharedFile {
  readonly document: string;
  readonly file: string;
  readonly line: string;
}

export const readsForReferences = (
  files: ReadonlyArray<PageFile>,
): Effect.Effect<
  ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>,
  PageBuildFailed
> =>
  Effect.forEach(
    files.filter((file) => isDocument(file.path) || contentType(file.path).startsWith("text/css")),
    (file) => Effect.map(file.read, (bytes) => ({ path: file.path, bytes })),
  );

export const unsharedReferences = (
  allPaths: ReadonlyArray<string>,
  files: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>,
  publicPaths: ReadonlyArray<string>,
): ReadonlyArray<UnsharedFile> => {
  const paths = new Set(allPaths);
  const pagePublic = hasPublicPage({ files: paths }, publicPaths);
  const text = (path: string) =>
    new TextDecoder().decode(files.find((file) => file.path === path)?.bytes ?? new Uint8Array());
  const found = new Map<string, string>();
  for (const document of [...paths].sort())
    if (
      isDocument(document) &&
      document !== "menubar.html" &&
      isPublicDocument(publicPaths, document)
    )
      for (const pathname of referencedPaths(document, documentReferences(text(document)))) {
        const file = fileFor(pathname, paths);
        if (file === undefined || isDocument(file)) continue;
        const named = [file];
        if (contentType(file).startsWith("text/css"))
          named.push(
            ...referencedPaths(file, stylesheetReferences(text(file))).flatMap((inner) => {
              const nested = fileFor(inner, paths);
              return nested === undefined || isDocument(nested) ? [] : [nested];
            }),
          );
        for (const each of named)
          if (!isPublicFile(publicPaths, each, pagePublic) && !found.has(each))
            found.set(each, document);
      }
  const byDirectory = new Map<string, Array<string>>();
  for (const file of found.keys()) {
    const directory = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    byDirectory.set(directory, [...(byDirectory.get(directory) ?? []), file]);
  }
  return [...found].map(([file, document]) => {
    const directory = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    const line =
      directory !== "" && (byDirectory.get(directory)?.length ?? 0) > 1
        ? `"/${directory}/*"`
        : `"/${file}"`;
    return { document, file, line };
  });
};

export const unsharedReferencesMessage = (unshared: ReadonlyArray<UnsharedFile>) => {
  const lines = [...new Set(unshared.map((each) => each.line))];
  return `A public page refers to files an anonymous visitor is refused: ${unshared
    .map((each) => `${each.file} (from ${each.document})`)
    .join(
      ", ",
    )}. With a public page, files under assets/ are public; any other file is public only when its path is declared. To share them, add ${lines.join(", ")} to the app's Access.declare({ public: [...] }).`;
};

export const routePageRequest = (
  request: PageRequest,
  page:
    | { readonly files: ReadonlySet<string>; readonly immutable?: ReadonlySet<string> }
    | undefined,
  publicPaths: ReadonlyArray<string>,
): PageRoute => {
  const appPublic = isPublic(publicPaths, request.pathname);
  const pagePublic = hasPublicPage(page, publicPaths);
  const readable = request.method === "GET" || request.method === "HEAD";
  if (request.pathname.startsWith(HOST_PATH_PREFIX)) {
    const host = (Object.keys(PAGE_HOST_PATHS) as Array<PageHostPath>).find(
      (key) => PAGE_HOST_PATHS[key] === request.pathname,
    );
    if (host === undefined) return { kind: "reserved" };
    if (!readable) return { kind: "refused", status: 405 };
    return {
      kind: "host",
      path: host,
      public: host === "session" || ((host === "icon" || host === "changes") && pagePublic),
    };
  }
  if (readable && page !== undefined) {
    const file = fileFor(request.pathname, page.files);
    if (file !== undefined)
      return {
        kind: "file",
        file,
        cache: cachePolicy(file, page.immutable?.has(file) === true),
        public: isDocument(file)
          ? file !== "menubar.html" && isPublicDocument(publicPaths, file)
          : isPublicFile(publicPaths, file, pagePublic),
      };
  }
  return {
    kind: "app",
    fallback: page !== undefined && request.method === "GET" && isNavigation(request),
    fallbackPublic: page !== undefined && isPublicDocument(publicPaths, "index.html"),
    public: appPublic,
  };
};

const TYPES: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json",
  map: "application/json",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
  txt: "text/plain; charset=utf-8",
  xml: "application/xml",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  webm: "video/webm",
  pdf: "application/pdf",
};

export const contentType = (file: string) =>
  TYPES[file.slice(file.lastIndexOf(".") + 1).toLowerCase()] ?? "application/octet-stream";

export const cacheHeader = (policy: CachePolicy, isPublic: boolean) =>
  policy === "no-store"
    ? "no-store"
    : policy === "immutable"
      ? `${isPublic ? "public" : "private"}, max-age=${appFileCacheSeconds}, immutable`
      : isPublic
        ? "no-cache"
        : "private, no-cache";

const tagOf = (bytes: Uint8Array) =>
  `"${createHash("sha256").update(bytes).digest("base64url").slice(0, 32)}"`;

const matchesTag = (header: string | undefined, tag: string) =>
  header !== undefined &&
  header
    .split(",")
    .map((each) => each.trim().replace(/^W\//u, ""))
    .some((each) => each === "*" || each === tag);

export interface PageFileConditions {
  readonly ifNoneMatch?: string | undefined;
  readonly range?: string | undefined;
  readonly ifRange?: string | undefined;
}

export const pageFileResponse = (
  file: string,
  bytes: Uint8Array,
  cache: CachePolicy,
  method = "GET",
  conditions: PageFileConditions = {},
) => {
  const tag = tagOf(bytes);
  const common = {
    "content-type": contentType(file),
    "cache-control": cacheHeader(cache, false),
    "x-content-type-options": "nosniff",
    "accept-ranges": "bytes",
    etag: tag,
  };
  if (matchesTag(conditions.ifNoneMatch, tag))
    return new Response(null, { status: 304, headers: common });
  const size = bytes.byteLength;
  const wanted =
    method === "GET" &&
    conditions.range !== undefined &&
    (conditions.ifRange === undefined || conditions.ifRange.trim() === tag)
      ? /^bytes=(\d*)-(\d*)$/u.exec(conditions.range.trim())
      : null;
  if (wanted !== null && (wanted[1] !== "" || wanted[2] !== "")) {
    const [start, end] =
      wanted[1] === ""
        ? [Math.max(0, size - Number(wanted[2])), size - 1]
        : [Number(wanted[1]), wanted[2] === "" ? size - 1 : Math.min(Number(wanted[2]), size - 1)];
    if (start >= size || start > end || (wanted[1] === "" && Number(wanted[2]) === 0))
      return new Response(null, {
        status: 416,
        headers: { ...common, "content-range": `bytes */${size}` },
      });
    const part = bytes.subarray(start, end + 1);
    return new Response(part as Uint8Array<ArrayBuffer>, {
      status: 206,
      headers: {
        ...common,
        "content-length": String(part.byteLength),
        "content-range": `bytes ${start}-${end}/${size}`,
      },
    });
  }
  return new Response(method === "HEAD" ? null : (bytes as Uint8Array<ArrayBuffer>), {
    status: 200,
    headers: { ...common, "content-length": String(size) },
  });
};

export const keptAssetPath = (request: PageRequest) => {
  if (request.method !== "GET" && request.method !== "HEAD") return undefined;
  const file = storedName(request.pathname);
  return file?.startsWith("assets/") === true && !file.endsWith("/") ? file : undefined;
};

export const indexOnlyAfterTheAppHasNoRouteSoAppHtmlRoutesWin = (
  route: PageRoute,
  status: number,
) => route.kind === "app" && route.fallback && status === 404;

export class PageStoreError extends Schema.TaggedError<PageStoreError>()("PageStoreError", {
  message: Schema.String,
}) {}

export const KeptBuildSchema = Schema.Struct({ publicAssets: Schema.Boolean });
export type KeptBuild = typeof KeptBuildSchema.Type;

export interface KeptFile {
  readonly bytes: Uint8Array;
  readonly publicAssets: boolean;
  readonly contentAddressed: boolean;
}

export const keptContentAddressed = (manifest: Option.Option<PageManifest>, file: string) =>
  Option.isSome(manifest) && manifest.value.immutable?.includes(file) === true;

export const keptCandidate = (file: string) => !isDocument(file);

export const preferPublic = (found: ReadonlyArray<KeptFile>): Option.Option<KeptFile> =>
  Option.fromUndefinedOr(found.find((each) => each.publicAssets) ?? found[0]);

export class PageStore extends Context.Service<
  PageStore,
  {
    readonly put: (
      app: string,
      build: string,
      page: BuiltPage,
    ) => Effect.Effect<void, PageStoreError>;
    readonly manifest: (
      app: string,
      build: string,
    ) => Effect.Effect<Option.Option<PageManifest>, PageStoreError>;
    readonly read: (
      app: string,
      build: string,
      file: string,
    ) => Effect.Effect<Option.Option<Uint8Array>, PageStoreError>;
    readonly retain: (
      app: string,
      builds: ReadonlyArray<string>,
    ) => Effect.Effect<void, PageStoreError>;
    readonly activated: (
      app: string,
      build: string,
      record: KeptBuild,
    ) => Effect.Effect<void, PageStoreError>;
    readonly readKept: (
      app: string,
      file: string,
    ) => Effect.Effect<Option.Option<KeptFile>, PageStoreError>;
  }
>()("@executor-js/apps-host/PageStore") {}

const safeId = /^[\w-]+$/u;
const stagingOf = (build: string) => `${build}.staging`;
const decodeKept = Schema.decodeUnknownOption(Schema.fromJsonString(KeptBuildSchema));

export const localPageStore = (
  directory: string,
): Layer.Layer<PageStore, never, FileSystem.FileSystem | Path.Path> =>
  Layer.effect(
    PageStore,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const checked = (id: string) =>
        safeId.test(id)
          ? Effect.succeed(id)
          : Effect.fail(new PageStoreError({ message: `${id} is not an id.` }));
      const appRoot = (app: string) => Effect.map(checked(app), (id) => path.join(directory, id));
      const root = (app: string, build: string) =>
        Effect.flatMap(appRoot(app), (base) =>
          Effect.map(checked(build), (id) => path.join(base, id)),
        );
      const inside = (base: string, file: string) => {
        const target = path.join(base, file);
        return target.startsWith(`${base}${path.sep}`)
          ? Effect.succeed(target)
          : Effect.fail(new PageStoreError({ message: `${file} is outside the page.` }));
      };
      const failed = (error: { readonly message: string }) =>
        new PageStoreError({ message: error.message });
      const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(PageManifestSchema));
      return PageStore.of({
        put: (app, build, page) =>
          Effect.gen(function* () {
            const base = yield* root(app, build);
            const unportable = unportablePath(page.files.map((file) => file.path));
            if (unportable !== undefined) return yield* new PageStoreError({ message: unportable });
            const staging = path.join(path.dirname(base), stagingOf(build));
            yield* fs.remove(staging, { recursive: true, force: true });
            const files = path.join(staging, "files");
            yield* fs.makeDirectory(files, { recursive: true });
            for (const file of page.files) {
              const target = yield* inside(files, file.path);
              yield* fs.makeDirectory(path.dirname(target), { recursive: true });
              yield* fs.writeFile(
                target,
                yield* file.read.pipe(Effect.mapError((error) => failed(error))),
              );
            }
            yield* fs.writeFileString(
              path.join(staging, "manifest.json"),
              JSON.stringify(manifestOf(page)),
            );
            yield* fs.remove(base, { recursive: true, force: true });
            yield* fs.rename(staging, base);
          }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error)))),
        manifest: (app, build) =>
          Effect.gen(function* () {
            const target = path.join(yield* root(app, build), "manifest.json");
            if (!(yield* fs.exists(target))) return Option.none();
            const manifest = decodeManifest(yield* fs.readFileString(target));
            if (Option.isNone(manifest))
              return yield* new PageStoreError({ message: `The page of ${build} is unreadable.` });
            return manifest;
          }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error)))),
        read: (app, build, file) =>
          Effect.gen(function* () {
            const target = yield* inside(path.join(yield* root(app, build), "files"), file);
            if (!(yield* fs.exists(target))) return Option.none();
            return Option.some(yield* fs.readFile(target));
          }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error)))),
        activated: (app, build, record) =>
          Effect.gen(function* () {
            const base = yield* root(app, build);
            if (!(yield* fs.exists(base))) return;
            yield* fs.writeFileString(path.join(base, "activated.json"), JSON.stringify(record));
          }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error)))),
        readKept: (app, file) =>
          Effect.gen(function* () {
            if (!keptCandidate(file)) return Option.none();
            const base = yield* appRoot(app);
            if (!(yield* fs.exists(base))) return Option.none();
            const found: Array<KeptFile> = [];
            for (const build of yield* fs.readDirectory(base)) {
              if (!safeId.test(build)) continue;
              const marker = path.join(base, build, "activated.json");
              if (!(yield* fs.exists(marker))) continue;
              const record = decodeKept(yield* fs.readFileString(marker));
              if (Option.isNone(record)) continue;
              const target = yield* inside(path.join(base, build, "files"), file);
              if (yield* fs.exists(target)) {
                const manifestFile = path.join(base, build, "manifest.json");
                const manifest = (yield* fs.exists(manifestFile))
                  ? decodeManifest(yield* fs.readFileString(manifestFile))
                  : Option.none();
                found.push({
                  bytes: yield* fs.readFile(target),
                  publicAssets: record.value.publicAssets,
                  contentAddressed: keptContentAddressed(manifest, file),
                });
              }
            }
            return preferPublic(found);
          }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error)))),
        retain: (app, builds) =>
          Effect.gen(function* () {
            const base = yield* appRoot(app);
            if (!(yield* fs.exists(base))) return;
            const keep = new Set(builds.flatMap((build) => [build, stagingOf(build)]));
            for (const entry of yield* fs.readDirectory(base))
              if (!keep.has(entry))
                yield* fs.remove(path.join(base, entry), { recursive: true, force: true });
          }).pipe(Effect.catchTag("PlatformError", (error) => Effect.fail(failed(error)))),
      });
    }),
  );
