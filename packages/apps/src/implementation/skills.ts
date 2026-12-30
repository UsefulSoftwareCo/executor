/** Remote skill readers return portable text bundles, never installed host files. */
import { Data, Effect, Ref, Result, Schema, Stream } from "effect";
import { Base64 } from "effect/encoding";
import { FetchHttpClient, HttpBody, HttpClient } from "effect/http";
import { skillFromFiles } from "./skill-files.ts";
import { accountProviderError, httpProviderError } from "./provider-error.ts";
import { InflateLimitExceeded } from "./inflate.ts";
import { failOnNetworkRefusal } from "./network.ts";
import {
  gitRequestHeaders,
  lsRefsRequest,
  parseLsRefs,
  parseTreeFetch,
  refCandidates,
  treeFetchRequest,
} from "./git.ts";
import { catalogCache, catalogScope, type CatalogScopeProblem } from "./catalog-cache.ts";
import { deferralOf, deferSkills, digest, skillFilesDigest } from "./deferred-skill-files.ts";
import type { AppCache } from "../contracts/cache.ts";
import type { JsonValue } from "../contracts/schema.ts";
import { NetworkRefused, networkRefusalStatus } from "../contracts/network.ts";
import { ProviderError } from "../contracts/provider-error.ts";
import {
  AppSkillMetadata,
  AppSkillSource,
  AppSkills,
  SkillFilePath,
  SkillLoadFailed,
  SkillServiceName,
  githubSkillLoadLimits,
  skillLoadLimits,
  type GitHubSkillOmission,
  type GitHubSkillsOptions,
  type SkillCacheOptions,
  type WellKnownSkillsOptions,
  type SkillTransport,
} from "../contracts/skills.ts";
import { canParseUrl } from "@executor-js/utils/url";

const failed = (reason: SkillLoadFailed["reason"]) => new SkillLoadFailed({ reason });
/** Keep only the status the request returned and whether it reported a rate limit. */
const rejected = (status: number, headers: Readonly<Record<string, string>>) =>
  new SkillLoadFailed({
    reason:
      httpProviderError(status, headers)?.reason === "rate_limited" ? "rate_limited" : "request",
    status,
  });
/** Describe a loader failure for people, naming the service it came from. */
const describe = (service: string, { reason, status }: SkillLoadFailed) => {
  switch (reason) {
    case "rate_limited":
      return `${service} is rate limiting skill requests (HTTP ${status}).`;
    case "request":
      return status === undefined
        ? `Could not reach ${service} to load skills.`
        : `${service} returned HTTP ${status} while loading skills.`;
    case "source":
      return `The ${service} skill source settings are not valid.`;
    case "document":
      return `A skill from ${service} is not a valid skill document.`;
    case "limit":
      return `The skills from ${service} exceed Executor’s file or size limits.`;
    case "changed":
      return `The skills on ${service} changed while they were being read.`;
    case "encoding":
      return `A skill file from ${service} is not valid UTF-8 text.`;
  }
};
/** Give every failure without a message one that names the service. */
export const withService =
  (service: string | undefined) =>
  <A, R>(effect: Effect.Effect<A, SkillLoadFailed | NetworkRefused, R>) =>
    service === undefined || !Schema.is(SkillServiceName)(service)
      ? effect
      : effect.pipe(
          Effect.mapError((error) =>
            Schema.is(SkillLoadFailed)(error) && !error.message
              ? new SkillLoadFailed({
                  reason: error.reason,
                  message: describe(service, error),
                  ...(error.status === undefined ? {} : { status: error.status }),
                  ...(error.missing === undefined ? {} : { missing: error.missing }),
                })
              : error,
          ),
        );
/** Keep network refusals and the loader's own failures; anything else did not load. */
const loaderFailure = (error: unknown, otherwise: () => SkillLoadFailed) =>
  Schema.is(SkillLoadFailed)(error) || Schema.is(NetworkRefused)(error) ? error : otherwise();
const parse = <S extends Schema.Top>(schema: S, input: unknown) =>
  Schema.decodeUnknownEffect(schema)(input).pipe(Effect.mapError(() => failed("document")));

const resourcePath = (path: string) => {
  if (!Schema.is(SkillFilePath)(path)) return false;
  try {
    return path.split("/").every((part) => {
      const decoded = decodeURIComponent(part);
      return (
        decoded !== "." && decoded !== ".." && !/[\\/]/.test(decoded) && !decoded.includes("\0")
      );
    });
  } catch {
    return false;
  }
};
const pathUrl = (base: string, path: string) =>
  new URL(path.split("/").map(encodeURIComponent).join("/"), base).href;

interface ReadRequest {
  readonly headers?: Readonly<Record<string, string>>;
  /** Describe a refusal by Executor's app network; defaults to the refusal itself. */
  readonly refused?: (refused: NetworkRefused) => SkillLoadFailed | NetworkRefused;
}

class GitHubFileOmitted extends Data.TaggedError("GitHubFileOmitted")<{
  readonly reason: "encoding" | "limit";
}> {}

/** One loader invocation owns its byte budget and all of its network requests. */
export const reader = (
  transport: SkillTransport,
  transferBytes: number = skillLoadLimits.totalBytes,
) =>
  Effect.gen(function* () {
    const budget = yield* Ref.make(0);
    const fetchBody = <A, E>(
      url: string,
      request: ReadRequest & { readonly body?: Uint8Array },
      read: (
        stream: Stream.Stream<Uint8Array, SkillLoadFailed>,
        length: string | undefined,
      ) => Effect.Effect<A, E>,
    ) =>
      Effect.gen(function* () {
        const parsed = yield* Effect.try({
          try: () => new URL(url),
          catch: () => failed("source"),
        });
        if (
          !["https:", "http:"].includes(parsed.protocol) ||
          parsed.username ||
          parsed.password ||
          parsed.hash
        )
          return yield* failed("source");
        const refusal = request.refused ?? ((refused: NetworkRefused) => refused);
        const client = HttpClient.withScope(yield* HttpClient.HttpClient);
        const headers = {
          "User-Agent": "executor-skills",
          Accept: "application/json, text/plain",
          "Cache-Control": "no-cache",
          ...request.headers,
        };
        const response = yield* (
          request.body === undefined
            ? client.get(parsed, { headers })
            : client.post(parsed, {
                headers,
                body: HttpBody.uint8Array(request.body, request.headers?.["Content-Type"]),
              })
        ).pipe(
          Effect.mapError((error) =>
            Schema.is(NetworkRefused)(error.cause) ? refusal(error.cause) : failed("request"),
          ),
        );
        yield* failOnNetworkRefusal(response).pipe(Effect.mapError(refusal));
        if (response.status < 200 || response.status >= 300)
          return yield* rejected(response.status, response.headers);
        const stream = response.stream.pipe(
          Stream.mapError(() => failed("request")),
          Stream.tap((chunk) =>
            Ref.updateAndGet(budget, (total) => total + chunk.byteLength).pipe(
              Effect.flatMap((total) =>
                total > transferBytes ? Effect.fail(failed("limit")) : Effect.void,
              ),
            ),
          ),
        );
        return yield* read(stream, response.headers["content-length"]);
      }).pipe(
        Effect.scoped,
        Effect.provide(FetchHttpClient.layer),
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.provideService(FetchHttpClient.Fetch, transport.fetch ?? globalThis.fetch),
      );
    /** Fetch one response body within the per-file and per-load byte limits. */
    const fetchBytes = (url: string, request: ReadRequest & { readonly body?: Uint8Array } = {}) =>
      fetchBody(url, request, (stream) =>
        Effect.gen(function* () {
          const chunks: Uint8Array[] = [];
          let size = 0;
          yield* stream.pipe(
            Stream.runForEach((chunk) =>
              Effect.gen(function* () {
                size += chunk.byteLength;
                if (size > skillLoadLimits.fileBytes) return yield* failed("limit");
                chunks.push(chunk);
              }),
            ),
          );
          const result = new Uint8Array(size);
          let offset = 0;
          for (const chunk of chunks) {
            result.set(chunk, offset);
            offset += chunk.byteLength;
          }
          return result;
        }),
      );
    const read = (url: string, request: ReadRequest = {}) =>
      fetchBytes(url, request).pipe(
        Effect.flatMap((result) =>
          Effect.try({
            try: () => new TextDecoder("utf-8", { fatal: true }).decode(result),
            catch: () => failed("encoding"),
          }),
        ),
      );
    const readGitHubFile = (url: string, request: ReadRequest) =>
      fetchBody(url, request, (stream, length) =>
        Effect.gen(function* () {
          if (Number(length) > skillLoadLimits.fileBytes)
            return yield* new GitHubFileOmitted({ reason: "limit" });
          const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
          const parts: string[] = [];
          let bytes = 0;
          const decode = (chunk?: Uint8Array) =>
            Effect.try({
              try: () => {
                const text = decoder.decode(chunk, { stream: chunk !== undefined });
                if (text.includes("\0")) throw new Error("File contains a NUL character");
                return text;
              },
              catch: () => new GitHubFileOmitted({ reason: "encoding" }),
            });
          yield* stream.pipe(
            Stream.runForEach((chunk) =>
              Effect.gen(function* () {
                bytes += chunk.byteLength;
                if (bytes > skillLoadLimits.fileBytes)
                  return yield* new GitHubFileOmitted({ reason: "limit" });
                parts.push(yield* decode(chunk));
              }),
            ),
          );
          parts.push(yield* decode());
          return { content: parts.join(""), bytes };
        }),
      );
    const json = (url: string) =>
      read(url).pipe(Effect.flatMap((text) => parse(Schema.fromJsonString(Schema.Unknown), text)));
    return { fetchBytes, read, readGitHubFile, json };
  });

type Remote = Effect.Success<ReturnType<typeof reader>>;
const unreadable = () =>
  new SkillLoadFailed({
    reason: "request",
    message: "GitHub returned a git response Executor could not read.",
  });
const git = <A>(run: () => A | Promise<A>) =>
  // oxlint-disable-next-line executor/authored-code-through-adapter -- this module's git parsing
  Effect.tryPromise({
    try: async () => run(),
    catch: (error) => (error instanceof InflateLimitExceeded ? failed("limit") : unreadable()),
  });

/** The hosts a GitHub read sends its token to; its provider must allow both. */
const githubHosts = ["github.com", "raw.githubusercontent.com"] as const;

/**
 * One read's requests to a repository, carrying the token on each when one is given. Git's smart
 * HTTP takes it as a Basic password and raw file reads as a token, so a handle in either is
 * replaced with the value only on requests to the provider's hosts.
 */
const githubRequests = (remote: Remote, repo: string, token: string | undefined) => {
  const refused = (host: string) => (refusal: NetworkRefused) =>
    refusal.refusal.reason === "credential_host"
      ? new SkillLoadFailed({
          reason: "source",
          status: networkRefusalStatus,
          message: `A request with the GitHub token to ${host} was refused because the account's provider does not declare that host. The provider must declare hosts ${githubHosts.join(" and ")}; reconnect an account connected with other hosts.`,
        })
      : refusal;
  const upload = (body: Uint8Array) =>
    remote.fetchBytes(`https://${githubHosts[0]}/${repo}.git/git-upload-pack`, {
      body,
      headers: {
        ...gitRequestHeaders,
        ...(token === undefined
          ? {}
          : { Authorization: `Basic ${Base64.encode(`x-access-token:${token}`)}` }),
      },
      refused: refused(githubHosts[0]),
    });
  const file = (commit: string, path: string) =>
    remote.readGitHubFile(pathUrl(`https://${githubHosts[1]}/${repo}/${commit}/`, path), {
      ...(token === undefined ? {} : { headers: { Authorization: `token ${token}` } }),
      refused: refused(githubHosts[1]),
    });
  return { repo, authenticated: token !== undefined, upload, file };
};
type GitHub = ReturnType<typeof githubRequests>;

/**
 * Resolve a branch, tag or HEAD with git's `ls-refs`, asking only for the matching refs so large
 * repositories stay small.
 */
const resolveCommit = (github: GitHub, ref: string | undefined) =>
  Effect.gen(function* () {
    const { repo } = github;
    if (ref !== undefined && /^[a-f0-9]{40}$/.test(ref)) return ref;
    const names = refCandidates(ref);
    const response = yield* github.upload(lsRefsRequest(names)).pipe(
      Effect.mapError((error) => {
        if (!Schema.is(SkillLoadFailed)(error) || error.reason !== "request") return error;
        if (!github.authenticated && (error.status === 404 || error.status === 401))
          return new SkillLoadFailed({
            reason: "source",
            message: `Reading GitHub repository ${repo} without credentials returned HTTP ${error.status}: it may not exist, or it may be private. To read a private repository, pass a GitHub account and its token.`,
            status: error.status,
            missing: "repository",
          });
        if (github.authenticated && error.status === 404)
          return new SkillLoadFailed({
            reason: "request",
            message: `GitHub repository ${repo} is not available with the account's token (HTTP 404). Check the repository name and that the token can read it.`,
            status: error.status,
          });
        return error;
      }),
    );
    const refs = yield* git(() => parseLsRefs(response));
    const commit = names.map((name) => refs.get(name)).find((sha) => sha !== undefined);
    if (commit === undefined)
      return yield* new SkillLoadFailed({
        reason: "source",
        message: `The refs read from GitHub repository ${repo} include no branch or tag named ${ref}.`,
        missing: "ref",
      });
    return commit;
  });

/** List files at a commit from a shallow git fetch of its trees, without file contents. */
const listFiles = (github: GitHub, commit: string, path: string | undefined) =>
  github
    .upload(treeFetchRequest(commit))
    .pipe(
      Effect.flatMap((response) =>
        git(() =>
          parseTreeFetch(response, commit, path, { objectBytes: skillLoadLimits.fileBytes }),
        ),
      ),
    );

/**
 * Resolve a ref once, then fetch all skill files from that exact commit. No request uses the
 * REST API, whose unauthenticated budget is shared by every client on the same IP address.
 */
const SkillDirectory = Schema.Struct({
  name: Schema.String,
  files: Schema.Array(Schema.Struct({ path: Schema.String, mode: Schema.String })),
});

/** Group the files at a commit by skill directory, within the file limit. */
const skillDirectories = (
  github: GitHub,
  commit: string,
  path: string | undefined,
): Effect.Effect<readonly (typeof SkillDirectory.Type)[], SkillLoadFailed | NetworkRefused> =>
  Effect.gen(function* () {
    const files = yield* listFiles(github, commit, path);
    const documents = files.filter(
      (file) => file.path === "SKILL.md" || file.path.endsWith("/SKILL.md"),
    );
    const directories = documents.map((document) => {
      const directory = document.path.slice(0, -"SKILL.md".length);
      return { name: directory, files: files.filter((file) => file.path.startsWith(directory)) };
    });
    if (
      directories.reduce((count, item) => count + item.files.length, 0) >
      githubSkillLoadLimits.files
    )
      return yield* failed("limit");
    return directories;
  });

const cacheFailure = (error: unknown) =>
  loaderFailure(
    error,
    () =>
      new SkillLoadFailed({
        reason: "request",
        message: "Executor could not read or update the app cache for skills.",
      }),
  );

/** A commit's immutable file list can itself span multiple cache entries. */
const cachedSkillDirectories = (
  cache: AppCache,
  github: GitHub,
  options: GitHubSkillsOptions,
  commit: string,
) =>
  catalogCache({
    cache,
    prefix: ["apps/githubSkills/directories", 2, options.repo, commit, options.path ?? null],
    freshFor: "7 days",
    staleFor: 0,
    chunked: true,
    schema: SkillDirectory,
    summary: { schema: Schema.String, of: ({ name }) => name },
    load: () =>
      skillDirectories(github, commit, options.path).pipe(Effect.map((tools) => ({ tools }))),
  }).pipe(
    Effect.flatMap((catalog) => catalog.list()),
    Effect.mapError(cacheFailure),
  );

/**
 * What one request says about a source's current publication, and how to load its skills. Equal
 * `id`s have equal skills, so a kept catalog with the same `id` is still current. A source that
 * cannot tell from that request has no `id`.
 */
interface Publication {
  readonly id: string | undefined;
  readonly load: Effect.Effect<typeof AppSkills.Type, SkillLoadFailed | NetworkRefused>;
}
/** The one request that checks a publication, bounded so a slow source fails the read promptly. */
const checked = <A, E>(request: Effect.Effect<A, E>) =>
  request.pipe(
    Effect.timeoutOrElse({
      duration: skillLoadLimits.checkMillis,
      orElse: () => Effect.fail(failed("request")),
    }),
  );

/**
 * Keep a loaded catalog in chunks that fit the app cache. Past `freshFor` it is
 * never served unchecked: the read awaits one request for the source's publication and loads the
 * source again only when that changed, so a read never answers with a catalog that a background
 * refresh replaces moments later. A failed check fails the read; the kept catalog stays for the
 * next one. The check keeps the author's fetch and uses the cache's signal.
 */
const cachedCatalog = (
  options: SkillCacheOptions & SkillTransport,
  prefix: readonly JsonValue[],
  publication: (
    transport: SkillTransport,
    cache: AppCache | undefined,
  ) => Effect.Effect<Publication, SkillLoadFailed | NetworkRefused>,
) => {
  if (options.cache === undefined)
    return publication(options, undefined).pipe(Effect.flatMap((source) => source.load));
  const { cache: given } = options;
  const at = deferralOf(given);
  const loadedByList = at?.deferral.defers === true;
  const catalogOn = (cache: AppCache) =>
    catalogCache({
      cache,
      ...(options.freshFor === undefined ? {} : { freshFor: options.freshFor }),
      ...(options.staleFor === undefined ? {} : { staleFor: options.staleFor }),
      stale: "revalidate",
      prefix,
      chunked: true,
      items: { digest: ({ files }) => skillFilesDigest(files) },
      schema: AppSkillSource,
      summary: {
        schema: Schema.Struct({ metadata: AppSkillMetadata, files: Schema.Int }),
        of: ({ files, ...metadata }) => ({ metadata, files: files.length }),
      },
      load: (context, kept) =>
        Effect.gen(function* () {
          const [checkedSource, keptCatalog] = yield* Effect.all(
            [
              Effect.result(
                context === undefined
                  ? publication(options, cache)
                  : publication({ fetch: options.fetch, signal: context.signal }, context.cache),
              ),
              Effect.result(kept ?? Effect.succeed(undefined)),
            ],
            { concurrency: "unbounded" },
          );
          if (Result.isFailure(checkedSource)) return yield* Effect.fail(checkedSource.failure);
          const source = checkedSource.success;
          if (source.id === undefined) return { tools: yield* source.load };
          if (Result.isFailure(keptCatalog)) return yield* Effect.fail(keptCatalog.failure);
          const previous = keptCatalog.success;
          const header = { publication: source.id };
          if (previous?.header?.["publication"] === source.id && (yield* previous.renew))
            return { tools: [], renewed: true, header };
          return { tools: yield* source.load, header };
        }),
    });
  const readWhole = (cache: AppCache) =>
    catalogOn(cache).pipe(Effect.flatMap((catalog) => catalog.list()));
  if (at === undefined) return readWhole(given).pipe(Effect.mapError(cacheFailure));
  const key = JSON.stringify([at.scope, prefix]);
  return Effect.suspend(() => {
    const whole = at.deferral.whole.get(key);
    if (whole !== undefined)
      return Effect.succeed(whole.map((skill) => ({ ...skill, files: [...skill.files] })));
    return catalogOn(given).pipe(
      Effect.flatMap((catalog) =>
        loadedByList && at.deferral.defers
          ? catalog.entries(given).pipe(
              Effect.map((entries) =>
                deferSkills(
                  at,
                  key,
                  readWhole,
                  entries.map(({ summary, digest, load }) => ({ ...summary, digest, load })),
                ),
              ),
            )
          : catalog.list(),
      ),
    );
  }).pipe(Effect.mapError(cacheFailure));
};

/** A token is a header value: visible ASCII, as GitHub tokens and Executor's handles are. */
const GitHubToken = Schema.String.check(Schema.isPattern(/^[\x21-\x7e]+$/u));

const scopeMessages = {
  "missing-account":
    "A GitHub token needs its account. Pass account: ctx.user.accounts.<slot> or ctx.app.accounts.<slot> with it.",
  "unselected-account": "The GitHub account is not one of this app's selected accounts.",
} satisfies Record<CatalogScopeProblem, string>;

/**
 * The cache a catalog lives in. A private catalog stays in its account's scope, as MCP and GraphQL
 * catalogs do, so another account never reads it. The token never enters a key.
 */
const githubCache = (options: GitHubSkillsOptions) =>
  options.account !== undefined && !Schema.is(GitHubToken)(options.token)
    ? Effect.fail(
        new SkillLoadFailed({
          reason: "source",
          message: "The GitHub account was passed without a valid token.",
        }),
      )
    : catalogScope(
        options,
        options.token,
        (problem) => new SkillLoadFailed({ reason: "source", message: scopeMessages[problem] }),
      );

/** GitHub rejected the account's token or refused its request; name the account. */
const attributed =
  (account: { readonly id: string } | undefined) =>
  (error: SkillLoadFailed | NetworkRefused): SkillLoadFailed | NetworkRefused | ProviderError =>
    account !== undefined &&
    Schema.is(SkillLoadFailed)(error) &&
    error.reason === "request" &&
    (error.status === 401 || error.status === 403)
      ? accountProviderError(
          new ProviderError({
            reason: error.status === 401 ? "unauthorized" : "rejected",
            status: error.status,
          }),
          account.id,
        )
      : error;

export const githubSkillsEffect = (
  options: GitHubSkillsOptions,
): Effect.Effect<typeof AppSkills.Type, SkillLoadFailed | NetworkRefused | ProviderError> =>
  Effect.gen(function* () {
    if (
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(options.repo) ||
      (options.path !== undefined && !resourcePath(options.path))
    )
      return yield* failed("source");
    const cache = yield* githubCache(options);
    return yield* cachedCatalog(
      cache === undefined ? options : { ...options, cache },
      ["apps/githubSkills/catalog", 1, options.repo, options.ref ?? null, options.path ?? null],
      (transport, cache) => githubPublication(options, transport, cache),
    );
  }).pipe(withService("GitHub"), Effect.mapError(attributed(options.account)));

/** A branch or tag resolves to its commit with one request; the commit identifies the files. */
const githubPublication = (
  options: GitHubSkillsOptions,
  transport: SkillTransport,
  cache: AppCache | undefined,
) =>
  Effect.gen(function* () {
    const github = githubRequests(
      yield* reader(transport, githubSkillLoadLimits.transferBytes),
      options.repo,
      options.token,
    );
    const commit = yield* checked(resolveCommit(github, options.ref));
    return {
      id: commit,
      load: githubCatalog(options, github, commit, cache),
    } satisfies Publication;
  });

const githubCatalog = (
  options: GitHubSkillsOptions,
  github: GitHub,
  commit: string,
  cache: AppCache | undefined,
) =>
  Effect.gen(function* () {
    const resources = yield* cache === undefined
      ? skillDirectories(github, commit, options.path)
      : cachedSkillDirectories(cache, github, options, commit);
    const budget = yield* Ref.make(0);
    const omissions: GitHubSkillOmission[] = [];
    const skills = yield* Effect.forEach(
      resources,
      ({ name: directory, files }) =>
        Effect.gen(function* () {
          const documentPath = `${directory}SKILL.md`;
          const fetchFile = ({ path, mode }: (typeof files)[number]) =>
            Effect.gen(function* () {
              const relative = path.slice(directory.length);
              if (!resourcePath(path) || !resourcePath(relative) || mode === "120000")
                return yield* failed("source");
              return { path: relative, ...(yield* github.file(commit, path)) };
            }).pipe(
              Effect.catchTag("GitHubFileOmitted", ({ reason }) =>
                Effect.sync(() => {
                  omissions.push({ path, reason });
                  return undefined;
                }),
              ),
            );
          const retain = ({
            path,
            content,
            bytes,
          }: {
            path: string;
            content: string;
            bytes: number;
          }) =>
            Effect.gen(function* () {
              const total = yield* Ref.updateAndGet(budget, (total) => total + bytes);
              if (total > skillLoadLimits.totalBytes) return yield* failed("limit");
              return { path, content };
            });
          const documentFile = files.find((file) => file.path === documentPath);
          if (documentFile === undefined) return yield* failed("document");
          const document = yield* fetchFile(documentFile);
          if (document === undefined) return undefined;
          const name = directory.slice(0, -1).split("/").at(-1);
          const parsed = yield* Effect.result(
            skillFromFiles(
              [document],
              directory === "" || name === undefined
                ? {}
                : { name, directory: directory.slice(0, -1) },
            ),
          );
          if (Result.isFailure(parsed)) {
            omissions.push({
              path: documentPath,
              reason: "document",
              detail: parsed.failure.reason,
            });
            return undefined;
          }
          const keptDocument = yield* retain(document);
          const sources = yield* Effect.forEach(
            files,
            (file) =>
              file.path === documentPath
                ? Effect.succeed(keptDocument)
                : fetchFile(file).pipe(
                    Effect.flatMap((read) =>
                      read === undefined ? Effect.succeed(undefined) : retain(read),
                    ),
                  ),
            { concurrency: skillLoadLimits.concurrency },
          );
          return { ...parsed.success, files: sources.filter((source) => source !== undefined) };
        }),
      { concurrency: 1 },
    );
    for (const omission of omissions) options.onOmission?.(omission);
    const available = skills.filter((skill) => skill !== undefined);
    if (available.length === 0 && omissions[0] !== undefined)
      return yield* new SkillLoadFailed({
        reason: omissions[0].reason,
        message: `None of the GitHub skill documents could be loaded. First omitted document: ${JSON.stringify(omissions[0].path).slice(0, 200)} (${omissions[0].reason === "document" ? omissions[0].detail : omissions[0].reason}).`,
      });
    return yield* parse(AppSkills, available);
  });

const Index = Schema.Struct({
  skills: Schema.Array(
    Schema.Struct({
      name: AppSkillMetadata.fields.name,
      version: Schema.optionalKey(Schema.String),
      files: Schema.Array(Schema.String),
    }),
  ),
});
/** Fetch all indexed files and reject a publication whose index changes during the read. */
export const wellKnownSkillsEffect = (options: WellKnownSkillsOptions) =>
  Effect.gen(function* () {
    const url = yield* Effect.try({
      try: () => new URL(options.url),
      catch: () => failed("source"),
    });
    if (url.pathname === "/") url.pathname = "/.well-known/agent-skills/index.json";
    else if (!url.pathname.endsWith("index.json"))
      url.pathname = `${url.pathname.replace(/\/$/, "")}/index.json`;
    return yield* cachedCatalog(
      options,
      ["apps/wellKnownSkills/catalog", 1, url.href],
      (transport) => wellKnownPublication(url, transport),
    );
  }).pipe(withService(canParseUrl(options.url) ? new URL(options.url).hostname : undefined));

/**
 * Read the index once. Publishers change an entry's `version` whenever its files change, so an
 * index whose every entry has one identifies its publication. Without versions only the files can
 * show a change, and every check loads them.
 */
const wellKnownPublication = (url: URL, transport: SkillTransport) =>
  Effect.gen(function* () {
    const remote = yield* reader(transport);
    const first = yield* checked(remote.read(url.href));
    const index = yield* parse(Schema.fromJsonString(Index), first);
    const id = index.skills.every((skill) => skill.version !== undefined)
      ? yield* digest(index.skills.map(({ name, version, files }) => [name, version, files]))
      : undefined;
    return { id, load: wellKnownCatalog(url, remote, first, index) } satisfies Publication;
  });

const wellKnownCatalog = (url: URL, remote: Remote, first: string, index: typeof Index.Type) =>
  Effect.gen(function* () {
    if (
      index.skills.reduce((count, skill) => count + skill.files.length, 0) > skillLoadLimits.files
    )
      return yield* failed("limit");
    const skills = yield* Effect.forEach(
      index.skills,
      (entry) =>
        Effect.gen(function* () {
          const base = new URL(`${encodeURIComponent(entry.name)}/`, url).href;
          const files = yield* Effect.forEach(
            entry.files,
            (path) =>
              Effect.gen(function* () {
                if (!resourcePath(path)) return yield* failed("source");
                return { path, content: yield* remote.read(pathUrl(base, path)) };
              }),
            { concurrency: skillLoadLimits.concurrency },
          );
          return yield* skillFromFiles(files, { name: entry.name }).pipe(
            Effect.mapError(() => failed("document")),
          );
        }),
      { concurrency: 1 },
    );
    if ((yield* remote.read(url.href)) !== first) return yield* failed("changed");
    return yield* parse(AppSkills, skills);
  });
