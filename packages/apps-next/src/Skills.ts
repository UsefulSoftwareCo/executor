/**
 * Skills an app serves from a source other than its own files, read on each request.
 *
 * ```ts
 * import { McpServer } from "apps"
 * import { Skills } from "apps/skills"
 * import { Layer } from "effect"
 * import { McpProtocol } from "effect/ai"
 *
 * const TeamSkills = Skills.github({ repo: "acme/agent-skills", path: "skills" })
 *
 * const Mcp = TeamSkills.pipe(
 *   Layer.provide(
 *     McpServer.layerHttpRequestScoped({
 *       name: "team-skills",
 *       version: "1.0.0",
 *       path: "/mcp",
 *       protocols: [McpProtocol.v2026_07_28],
 *     }),
 *   ),
 * )
 *
 * export const app = Layer.mergeAll(Mcp)
 * ```
 */
import { Effect, Layer, Option, Predicate, Schema } from "effect";
import { McpSchema } from "effect/ai";
import {
  FetchHttpClient,
  HttpClient,
  type HttpClientError,
  HttpClientRequest,
  type HttpClientResponse,
} from "effect/http";
import { KeyValueStore } from "effect/persistence";
import type * as Accounts from "./Accounts.ts";
import * as McpServer from "./McpServer.ts";
import * as Session from "./Session.ts";

/** The HTTP client a source reads with: an account's, or one the author composes. */
export type SourceHttp =
  | HttpClient.HttpClient
  | HttpClient.HttpClient.With<HttpClientError.HttpClientError | Accounts.AccountError>;

/** How a source reaches its files, run on each request so it is the caller's. */
export type SourceHttpOption<R> =
  | Effect.Effect<SourceHttp, Session.NoSession | Accounts.AccountError, R>
  | undefined;

export interface GithubOptions<R = never> {
  /** The repository, `owner/name`. */
  readonly repo: string;
  /** The directory the skills are under, each a directory holding a `SKILL.md`. Default: the root. */
  readonly path?: string | undefined;
  /** The branch, tag or commit to read. Default: the repository's default branch. */
  readonly ref?: string | undefined;
  /**
   * How to reach GitHub, run on each request: an account's `http` for a private repository.
   * Default: the app's own `HttpClient`, for a public one.
   */
  readonly http?: SourceHttpOption<R>;
  /** GitHub's API address. Default: `https://api.github.com`. */
  readonly api?: string | undefined;
}

export interface WellKnownOptions<R = never> {
  /**
   * The publication: a site (its `/.well-known/agent-skills/index.json` is read), a
   * directory (its `index.json`), or the index itself.
   */
  readonly url: string;
  /** How to reach the site, run on each request. Default: the app's own `HttpClient`. */
  readonly http?: SourceHttpOption<R>;
}

const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;

const maxFilesPerSkill = 512;

const maxBytesPerSkill = 16 * 1024 * 1024;

const maxFiles = 1_000;

const maxFileBytes = 2_000_000;

const maxTotalBytes = 20_000_000;

const chunkBytes = 1_000_000;

const Tree = Schema.Struct({
  sha: Schema.String,
  truncated: Schema.optional(Schema.Boolean),
  tree: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      type: Schema.String,
      sha: Schema.String,
      size: Schema.optional(Schema.Number),
    }),
  ),
});

const PublishedIndex = Schema.Struct({
  skills: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      version: Schema.optional(Schema.String),
      files: Schema.Array(Schema.String),
    }),
  ),
});

const Index = Schema.Struct({
  skills: Schema.Array(
    Schema.Struct({
      uri: Schema.String,
      files: Schema.Array(Schema.Struct({ path: Schema.String, chunks: Schema.Int })),
    }),
  ),
});
type Index = typeof Index.Type;
const decodeIndex = Schema.decodeUnknownOption(Schema.fromJsonString(Index));

const Pointer = Schema.Struct({ id: Schema.String });
const decodePointer = Schema.decodeUnknownOption(Schema.fromJsonString(Pointer));

interface ReadFile {
  readonly path: string;
  readonly content: Uint8Array;
}

interface ReadSkill {
  readonly uri: string;
  readonly files: ReadonlyArray<ReadFile>;
}

class SourceFailed extends Schema.TaggedError<SourceFailed>()("SourceFailed", {
  message: Schema.String,
}) {}

const optionsOf = (skill: ReadSkill): McpServer.SkillOptions => ({
  uri: skill.uri,
  files: Object.fromEntries(
    skill.files.map((file) => [file.path, file.content]),
  ) as McpServer.SkillOptions["files"],
});

const owns = (skill: Index["skills"][number], uri: string) => {
  const root = skill.uri.slice(0, -"SKILL.md".length);
  return (
    uri === skill.uri ||
    (uri.startsWith(root) && skill.files.some((file) => file.path === uri.slice(root.length)))
  );
};

const joined = (chunks: ReadonlyArray<Uint8Array>) => {
  const content = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
  let offset = 0;
  for (const chunk of chunks) {
    content.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return content;
};

const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");

const digestOf = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map(hex),
  );

const isSafePath = (path: string) =>
  path !== "" &&
  !path.startsWith("/") &&
  path.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

/**
 * Which skills of a source are within today's limits and Effect's, by the sizes of their
 * files, logging each one left out: a file over 2 MB, more than 512 files or 16 MiB in a
 * skill, or the source's skills passing 1,000 files or 20 MB in all.
 */
const limited = <
  A extends {
    readonly name: string;
    readonly paths: ReadonlyArray<string>;
    readonly sizes: ReadonlyArray<number>;
  },
>(
  label: string,
  skills: ReadonlyArray<A>,
) =>
  Effect.gen(function* () {
    const kept: Array<A> = [];
    let totalFiles = 0;
    let totalBytes = 0;
    for (const skill of skills) {
      const bytes = skill.sizes.reduce((sum, size) => sum + size, 0);
      const largest = Math.max(0, ...skill.sizes);
      const largestPath = skill.paths[skill.sizes.indexOf(largest)] ?? "";
      const reason =
        largest > maxFileBytes
          ? `its file ${largestPath} has ${largest} bytes, over the limit of ${maxFileBytes}`
          : skill.sizes.length > maxFilesPerSkill || bytes > maxBytesPerSkill
            ? `it has ${skill.sizes.length} files and ${bytes} bytes, over a skill's ${maxFilesPerSkill} files or ${maxBytesPerSkill} bytes`
            : totalFiles + skill.sizes.length > maxFiles || totalBytes + bytes > maxTotalBytes
              ? `the source's skills would pass ${maxFiles} files or ${maxTotalBytes} bytes in all`
              : undefined;
      if (reason !== undefined) {
        yield* Effect.logWarning(`Skills: left out ${skill.name} of ${label}: ${reason}`);
        continue;
      }
      totalFiles += skill.sizes.length;
      totalBytes += bytes;
      kept.push(skill);
    }
    return kept;
  });

const checked = (label: string) => (response: HttpClientResponse.HttpClientResponse) =>
  response.status >= 200 && response.status < 300
    ? Effect.succeed(response)
    : Effect.fail(new SourceFailed({ message: `${label} answered ${response.status}` }));

const sent = (http: HttpClient.HttpClient, request: HttpClientRequest.HttpClientRequest) =>
  http
    .execute(request)
    .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }));

const failedText = (label: string, error: unknown) =>
  Predicate.isTagged(error, "SourceFailed") && Predicate.hasProperty(error, "message")
    ? `The skills of ${String(error.message)}`
    : Predicate.isTagged(error, "NoSession") ||
        Predicate.isTagged(error, "NotLinked") ||
        Predicate.isTagged(error, "NeedsReconnection")
      ? `The skills of ${label} need a linked account (${String((error as { _tag: string })._tag)})`
      : `The skills of ${label} could not be read`;

/**
 * A source's skills on the shared skill catalog. On each request `identify` names the
 * publication now served: an id when it can be named without reading the files (a commit, or
 * an index whose every skill has a version), or none. A named publication is read once and
 * kept in the app's `KeyValueStore`, each file in pieces of 1 MB under a Durable Object's 2 MB
 * row; one without a name is read on each request and not kept.
 */
const sourceCatalog = <R>(options: {
  readonly label: string;
  readonly storeKey: string;
  readonly http: SourceHttpOption<R>;
  readonly identify: (http: HttpClient.HttpClient) => Effect.Effect<string | undefined, unknown, R>;
  readonly read: (
    http: HttpClient.HttpClient,
    id: string | undefined,
  ) => Effect.Effect<ReadonlyArray<ReadSkill>, unknown, R>;
}) => {
  const { label } = options;
  const scope =
    options.http === undefined
      ? Effect.succeed("app")
      : Session.current.pipe(
          Effect.map((session) => `user:${encodeURIComponent(session.user.id)}`),
          Effect.catchTag("NoSession", () => Effect.succeed("app")),
        );
  const client = Effect.gen(function* () {
    const author: SourceHttp =
      options.http === undefined ? yield* HttpClient.HttpClient : yield* options.http;
    return author as HttpClient.HttpClient;
  });
  const chunkKeyIn =
    (storeKey: string) => (id: string, skill: number, file: number, chunk: number) =>
      `${storeKey}/${id}/file/${skill}/${file}/${chunk}`;
  const indexOf = (skills: ReadonlyArray<ReadSkill>): Index => ({
    skills: skills.map((skill) => ({
      uri: skill.uri,
      files: skill.files.map((file) => ({
        path: file.path,
        chunks: Math.max(1, Math.ceil(file.content.byteLength / chunkBytes)),
      })),
    })),
  });
  const current = Effect.gen(function* () {
    const store = yield* KeyValueStore.KeyValueStore;
    const http = yield* client;
    const storeKey = `${options.storeKey}/${yield* scope}`;
    const chunkKey = chunkKeyIn(storeKey);
    const id = yield* options.identify(http);
    if (id === undefined) {
      const skills = yield* options.read(http, undefined);
      return {
        index: indexOf(skills),
        load: (position: number) => Effect.succeed(skills[position]),
      };
    }
    const pointer = yield* store.get(`${storeKey}/pointer`);
    const kept = pointer === undefined ? Option.none() : decodePointer(pointer);
    if (Option.isSome(kept) && kept.value.id === id) {
      const text = yield* store.get(`${storeKey}/${id}/index`);
      const index = text === undefined ? Option.none() : decodeIndex(text);
      if (Option.isSome(index))
        return {
          index: index.value,
          load: (position: number) =>
            Effect.gen(function* () {
              const skill = index.value.skills[position];
              if (skill === undefined) return undefined;
              const files = yield* Effect.forEach(skill.files, (file, fileIndex) =>
                Effect.map(
                  Effect.forEach(
                    Array.from({ length: file.chunks }, (_, chunk) => chunk),
                    (chunk) => store.getUint8Array(chunkKey(id, position, fileIndex, chunk)),
                  ),
                  (chunks) =>
                    chunks.every((chunk) => chunk !== undefined)
                      ? { path: file.path, content: joined(chunks) }
                      : undefined,
                ),
              );
              return files.every((file) => file !== undefined)
                ? { uri: skill.uri, files: files.filter((file) => file !== undefined) }
                : undefined;
            }),
        };
    }
    const skills = yield* options.read(http, id);
    yield* store.clearPrefix(`${storeKey}/${id}/`);
    for (const [position, skill] of skills.entries())
      for (const [fileIndex, file] of skill.files.entries())
        for (let chunk = 0; chunk * chunkBytes < Math.max(file.content.byteLength, 1); chunk++)
          yield* store.set(
            chunkKey(id, position, fileIndex, chunk),
            file.content.subarray(chunk * chunkBytes, (chunk + 1) * chunkBytes),
          );
    const index = indexOf(skills);
    yield* store.set(`${storeKey}/${id}/index`, JSON.stringify(index));
    yield* store.set(`${storeKey}/pointer`, JSON.stringify({ id }));
    if (Option.isSome(kept) && kept.value.id !== id)
      yield* store.clearPrefix(`${storeKey}/${kept.value.id}/`);
    return { index, load: (position: number) => Effect.succeed(skills[position]) };
  });
  return McpServer.skillCatalog({
    list: current.pipe(
      Effect.flatMap(({ index, load }) =>
        Effect.forEach(index.skills, (_, position) => load(position)),
      ),
      Effect.map((skills) =>
        skills.flatMap((skill) => (skill === undefined ? [] : [optionsOf(skill)])),
      ),
      Effect.catch((error) =>
        Effect.fail(
          new McpSchema.McpErrorBase({
            code: McpSchema.INTERNAL_ERROR_CODE,
            message: failedText(label, error),
            data: { reason: "source-failed", source: label },
          }),
        ),
      ),
    ),
    read: (uri) =>
      !uri.startsWith("skill://")
        ? Effect.succeed(undefined)
        : current.pipe(
            Effect.flatMap(({ index, load }) => {
              const position = index.skills.findIndex((candidate) => owns(candidate, uri));
              return position === -1 ? Effect.succeed(undefined) : load(position);
            }),
            Effect.map((skill) => (skill === undefined ? undefined : optionsOf(skill))),
            Effect.catch((error) =>
              Effect.fail(new McpSchema.InternalError({ message: failedText(label, error) })),
            ),
          ),
  });
};

type SourceLayer<R> = Layer.Layer<
  never,
  never,
  McpServer.ToolCatalogs | HttpClient.HttpClient | KeyValueStore.KeyValueStore | R
>;

/**
 * Serve the skills of a GitHub repository: every directory under `path` that holds a
 * `SKILL.md` is a skill, served as `skill://<its directory under path>/SKILL.md` with all its
 * files.
 *
 * **Details**
 *
 * - Each request resolves `ref` to a commit once and reads every file from that commit. What a
 *   commit holds is kept in the app's `KeyValueStore`, so a request on an unchanged commit
 *   reads GitHub once, to resolve the ref.
 * - A skill Effect refuses (no frontmatter, a name that is not its directory's) is left out,
 *   and the app's log says why. So is one past today's limits: a file over 2 MB, more than 512
 *   files or 16 MiB in a skill, or the repository's skills past 1,000 files or 20 MB in all.
 * - A failure to reach GitHub fails the skills request alone, with a fixed text naming the
 *   repository; tools and other parts keep working.
 */
export const github = <R = never>(options: GithubOptions<R>): SourceLayer<R> => {
  if (!repoPattern.test(options.repo))
    throw new Error(`Skills.github: "${options.repo}" must be owner/name`);
  const api = (options.api ?? "https://api.github.com").replace(/\/+$/u, "");
  const root = (options.path ?? "").replace(/^\/+|\/+$/gu, "");
  const label = `${options.repo}${root === "" ? "" : `/${root}`}`;
  const get = (http: HttpClient.HttpClient, path: string, accept: string) =>
    sent(
      http,
      HttpClientRequest.get(`${api}${path}`).pipe(
        HttpClientRequest.setHeaders({ accept, "x-github-api-version": "2022-11-28" }),
      ),
    ).pipe(Effect.flatMap(checked(`${label}: GitHub`)));
  return sourceCatalog({
    label,
    storeKey: `apps/skills/github/${encodeURIComponent(options.repo)}/${encodeURIComponent(root)}`,
    http: options.http,
    identify: (http) =>
      get(
        http,
        `/repos/${options.repo}/commits/${encodeURIComponent(options.ref ?? "HEAD")}`,
        "application/vnd.github.sha",
      ).pipe(
        Effect.flatMap((response) => response.text),
        Effect.map((text) => text.trim()),
      ),
    read: (http, commit) =>
      Effect.gen(function* () {
        const tree = yield* get(
          http,
          `/repos/${options.repo}/git/trees/${commit ?? "HEAD"}?recursive=1`,
          "application/vnd.github+json",
        ).pipe(
          Effect.flatMap((response) => response.json),
          Effect.flatMap(Schema.decodeUnknownEffect(Tree)),
        );
        if (tree.truncated === true)
          yield* Effect.logWarning(
            `Skills.github: GitHub's listing of ${label} at ${commit ?? "HEAD"} was cut short; some skills may be missing`,
          );
        const under = root === "" ? "" : `${root}/`;
        const blobs = tree.tree.filter(
          (entry) => entry.type === "blob" && entry.path.startsWith(under),
        );
        const directories = blobs
          .filter((entry) => entry.path.endsWith("/SKILL.md"))
          .map((entry) => entry.path.slice(under.length, -"/SKILL.md".length))
          .filter((directory) => directory !== "");
        const found = directories.map((directory) => {
          const prefix = `${under}${directory}/`;
          const files = blobs.filter(
            (entry) =>
              entry.path.startsWith(prefix) &&
              !directories.some(
                (other) =>
                  other !== directory &&
                  other.startsWith(`${directory}/`) &&
                  entry.path.startsWith(`${under}${other}/`),
              ),
          );
          return {
            name: directory,
            prefix,
            files,
            paths: files.map((entry) => entry.path.slice(prefix.length)),
            sizes: files.map((entry) => entry.size ?? 0),
          };
        });
        const admitted = yield* limited(label, found);
        return yield* Effect.forEach(admitted, (skill) =>
          Effect.map(
            Effect.forEach(
              skill.files,
              (entry) =>
                get(
                  http,
                  `/repos/${options.repo}/git/blobs/${entry.sha}`,
                  "application/vnd.github.raw",
                ).pipe(
                  Effect.flatMap((response) => response.arrayBuffer),
                  Effect.map((buffer) => ({
                    path: entry.path.slice(skill.prefix.length),
                    content: new Uint8Array(buffer),
                  })),
                ),
              { concurrency: 8 },
            ),
            (files): ReadSkill => ({ uri: `skill://${skill.name}/SKILL.md`, files }),
          ),
        );
      }),
  });
};

/**
 * Serve the skills of a published index (`/.well-known/agent-skills/index.json`): each entry
 * names a skill and its files, read from `<the index's directory>/<name>/<file>` and served as
 * `skill://<name>/SKILL.md`.
 *
 * **Details**
 *
 * - When every entry has a `version`, the index names its publication, which is read once and
 *   kept in the app's `KeyValueStore` until an entry's name, version or files change. Without
 *   versions only the files can show a change, so every request reads them.
 * - A publication whose index changes while its files are read is refused, as today's format
 *   does, so a skill is never served from two publications at once.
 * - A file path that leaves its skill fails the source. The limits and failures are those of
 *   {@link github}.
 */
export const wellKnown = <R = never>(options: WellKnownOptions<R>): SourceLayer<R> => {
  const url = new URL(options.url);
  if (url.pathname === "/") url.pathname = "/.well-known/agent-skills/index.json";
  else if (!url.pathname.endsWith("index.json"))
    url.pathname = `${url.pathname.replace(/\/$/u, "")}/index.json`;
  const indexUrl = url.href;
  const label = indexUrl;
  const textOf = (http: HttpClient.HttpClient, target: string) =>
    sent(http, HttpClientRequest.get(target)).pipe(
      Effect.flatMap(checked(label)),
      Effect.flatMap((response) => response.text),
    );
  const bytesOf = (http: HttpClient.HttpClient, target: string) =>
    sent(http, HttpClientRequest.get(target)).pipe(
      Effect.flatMap(checked(label)),
      Effect.flatMap((response) => response.arrayBuffer),
      Effect.map((buffer) => new Uint8Array(buffer)),
    );
  const published = (http: HttpClient.HttpClient) =>
    Effect.flatMap(textOf(http, indexUrl), (text) =>
      Effect.map(
        Schema.decodeUnknownEffect(Schema.fromJsonString(PublishedIndex))(text),
        (index) => ({ text, index }),
      ),
    );
  const publicationOf = (index: typeof PublishedIndex.Type) =>
    index.skills.every((skill) => skill.version !== undefined)
      ? digestOf(
          JSON.stringify(index.skills.map(({ name, version, files }) => [name, version, files])),
        )
      : Effect.succeed(undefined);
  return sourceCatalog({
    label,
    storeKey: `apps/skills/well-known/${encodeURIComponent(indexUrl)}`,
    http: options.http,
    identify: (http) => Effect.flatMap(published(http), ({ index }) => publicationOf(index)),
    read: (http, id) =>
      Effect.gen(function* () {
        const first = yield* published(http);
        if (id !== undefined && (yield* publicationOf(first.index)) !== id)
          return yield* new SourceFailed({
            message: `${label}: the index changed while it was read`,
          });
        for (const skill of first.index.skills)
          if (!isSafePath(skill.name) || skill.name.includes("/") || !skill.files.every(isSafePath))
            return yield* new SourceFailed({
              message: `${label}: an entry's path leaves its skill`,
            });
        const read = yield* Effect.forEach(first.index.skills, (skill) =>
          Effect.map(
            Effect.forEach(
              skill.files,
              (path) =>
                Effect.map(
                  bytesOf(
                    http,
                    new URL(
                      path.split("/").map(encodeURIComponent).join("/"),
                      new URL(`${encodeURIComponent(skill.name)}/`, indexUrl),
                    ).href,
                  ),
                  (content) => ({ path, content }),
                ),
              { concurrency: 8 },
            ),
            (files) => ({
              name: skill.name,
              files,
              paths: files.map((file) => file.path),
              sizes: files.map((file) => file.content.byteLength),
            }),
          ),
        );
        if ((yield* textOf(http, indexUrl)) !== first.text)
          return yield* new SourceFailed({
            message: `${label}: the index changed while it was read`,
          });
        const admitted = yield* limited(label, read);
        return admitted.map((skill): ReadSkill => ({
          uri: `skill://${skill.name}/SKILL.md`,
          files: skill.files,
        }));
      }),
  });
};
