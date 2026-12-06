/**
 * `apps/testing`: run an app's code on a laptop, with no Executor.
 *
 * The app's Layer is built on the same Effect services the runtime gives it on
 * Executor: `SqlClient` over a SQLite file (or memory), Effect's own
 * single-process cluster and workflow engine over that database,
 * `KeyValueStore` in a table, `HttpRouter`, `FileSystem` in memory, `Config`
 * from the settings a test gives, and stand-ins for linked accounts. Time is
 * Effect's `TestClock`: `advance` moves it and runs whatever came due, so a
 * workflow that sleeps a day is tested in a second. Running the real engine is
 * the point: it is what catches replay mistakes, such as reading the clock
 * outside an activity.
 *
 * ```ts
 * import { it, expect } from "@effect/vitest"
 * import * as Testing from "apps/testing"
 * import { app } from "../index.ts"
 *
 * it.effect("a note is added", () =>
 *   Effect.gen(function*() {
 *     const notes = yield* Testing.make(app, { migrations: new URL("../migrations", import.meta.url) })
 *     const added = yield* notes.callTool("add_note", { text: "hi" }, { as: "u1" })
 *     expect(added.structured).toMatchObject({ text: "hi" })
 *   }).pipe(Effect.scoped))
 * ```
 */
import {
  Cause,
  Clock,
  ConfigProvider,
  Context,
  Duration,
  Effect,
  Exit,
  Inspectable,
  Layer,
  Logger,
  Schema,
  Scope,
} from "effect";
import { ClusterWorkflowEngine, Sharding, SingleRunner } from "effect/cluster";
import * as Digest from "effect/crypto/Digest";
import { FetchHttpClient, HttpClient, HttpEffect, HttpRouter } from "effect/http";
import { KeyValueStore } from "effect/persistence";
import { Migrator, SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { DurableClock } from "effect/workflow";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import {
  type AccountCheckKind,
  type AccountCredential,
  type AccountList,
  type AccountOwnerEntry,
  type AccountProfile,
  type AccountRef,
  type CallerIdentity,
  type FileInfo,
  type HostCapabilities,
  type HostFiles,
  IDENTITY_HEADER,
  type Result,
} from "./contract.ts";
import * as Access from "./Access.ts";
import { isPublic } from "./Access.ts";
import * as Accounts from "./Accounts.ts";
import * as CatalogStore from "./internal/catalog-store.ts";
import * as Events from "./internal/events.ts";
import * as Settings from "./Settings.ts";
import * as Files from "./internal/files.ts";
import { setSourceFiles } from "./internal/source-files.ts";
import { servedSourceFile } from "./internal/source-rule.ts";
import { Host } from "./internal/host.ts";
import { migrationKey, sqlMigrationByStatement } from "./migrations.ts";

/**
 * `@effect/sql-sqlite-node` is an optional peer of `apps`: a deploy never installs it, and an
 * author's tests do. Loaded here, so `apps` itself does not need it.
 */
const sqliteNode = Effect.tryPromise({
  try: () => import("@effect/sql-sqlite-node/SqliteClient"),
  catch: () =>
    new Error(
      'apps/testing runs the app on SQLite through "@effect/sql-sqlite-node". Add it to your test dependencies: bun add -d @effect/sql-sqlite-node@4.1.6',
    ),
}).pipe(Effect.orDie);

const appSourceFiles = (root: URL | string) => {
  const base = typeof root === "string" ? root : fileURLToPath(root);
  const found: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relative = path.relative(base, full).split(path.sep).join("/");
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== ".git") walk(full);
      } else if (servedSourceFile(relative)) found[relative] = readFileSync(full, "utf8");
    }
  };
  walk(base);
  return found;
};

export interface Options {
  /** The app's `migrations/` folder. */
  readonly migrations?: URL | string | undefined;
  /**
   * The app's root folder, e.g. `new URL("..", import.meta.url)`: `apps/source` serves its text
   * files, chosen as the host's build chooses them. Without it `apps/source` serves no file.
   */
  readonly source?: URL | string | undefined;
  /** Settings and secrets, as `Config` reads them. */
  readonly settings?: Readonly<Record<string, string>> | undefined;
  /**
   * Linked accounts: `"<account>"` for an `app` account, `"<account>:<userId>"` for a member's
   * (split at the first colon). Under a `Provider.many` slot each of an owner's accounts ends in
   * `#<id>`, its id: `"mail:u1#work"`, `"mail:u1#home"`. Each value is the token, or the credential with its fields,
   * expiry, scopes and the account's label. Anything else is not linked. A token the app reports
   * as rejected is not renewed: the next request for it says the account needs reconnecting.
   */
  readonly tokens?: Readonly<Record<string, string | TestCredential>> | undefined;
  /**
   * The HTTP client the app gets, in place of `fetch`: its own requests and every linked
   * account's `http` go through it, so a test can answer as the service would. Default: `fetch`.
   */
  readonly http?: HttpClient.HttpClient | undefined;
  /**
   * Which of the app's log lines are also printed, with their cause: `"errors"` (the default)
   * prints what it logs at `Error` and above, `"all"` everything, `"none"` nothing. Every line is
   * kept for `logs` either way.
   */
  readonly print?: "errors" | "all" | "none" | undefined;
  /**
   * Where the test clock starts, in epoch milliseconds or as a `Date`. Default: the real time
   * when the test starts, so what the app writes sorts after data seeded from today.
   */
  readonly now?: number | Date | undefined;
  /** A SQLite file, to keep the data between runs. Default: in memory. */
  readonly database?: string | undefined;
  readonly appUrl?: string | undefined;
}

export interface TestCredential {
  /** The provider's `auth` key the member signed in with. Defaults to the first method the provider declares. */
  readonly method?: string | undefined;
  readonly token: string;
  readonly fields?: Readonly<Record<string, string>> | undefined;
  readonly expiresAt?: number | null | undefined;
  readonly scopes?: ReadonlyArray<string> | undefined;
  readonly label?: string | undefined;
}

export interface ToolCall {
  readonly resultType: string;
  readonly isError: boolean;
  /** The tool's result, decoded from `structuredContent`. */
  readonly structured: unknown;
  /** The first text block. */
  readonly text: string | undefined;
  /** For `input_required`: each question, by key. */
  readonly questions: Readonly<Record<string, { readonly message: string }>>;
  /** For `input_required`: hand back with the answers. */
  readonly requestState: string | undefined;
  /**
   * What the app logged as an error while the call ran, each with its cause in full: a tool that
   * died answers the agent only "internal server error", and its defect is here.
   */
  readonly errors: ReadonlyArray<string>;
}

/** One tool as the app's MCP server lists it (`tools/list`). */
export interface ListedTool {
  readonly name: string;
  readonly description: string | undefined;
  readonly inputSchema: unknown;
  readonly outputSchema: unknown;
  /** The tool's annotations, such as `readOnlyHint`. */
  readonly annotations: Readonly<Record<string, unknown>>;
  /** The tool's `_meta`, such as an MCP App's `ui`. */
  readonly meta: Readonly<Record<string, unknown>>;
}

/** One event the app emitted. */
export interface EmittedTestEvent {
  readonly name: string;
  readonly id: string;
  /** Epoch milliseconds. */
  readonly occurredAt: number;
  readonly data: unknown;
  /** The member the emit named with `member`, `null` for anyone who may use the app. */
  readonly member: string | null;
}

/** One skill as the app's MCP server lists it (`skills/list`). */
export interface ListedSkill {
  /** The skill's `SKILL.md` URI, such as `skill://refunds/SKILL.md`. */
  readonly uri: string;
  /** The frontmatter of its `SKILL.md`, `name` and `description` among it. */
  readonly frontmatter: Readonly<Record<string, unknown>>;
  /** Each of its files, with its URI, size in bytes and digest. */
  readonly files: ReadonlyArray<{
    readonly uri: string;
    readonly size: number;
    readonly digest: string;
  }>;
}

/** One file of a skill as the app's MCP server serves it (`resources/read`). */
export interface SkillFile {
  readonly uri: string;
  readonly mimeType: string | undefined;
  /** The file's text, for a text file. */
  readonly text: string | undefined;
  /** The file's bytes, for any other file. */
  readonly bytes: Uint8Array | undefined;
}

/** One line the app logged. */
export interface LogLine {
  readonly time: number;
  readonly level: string;
  readonly message: string;
  /** The cause, rendered with `Cause.pretty`, when the line carries one. */
  readonly cause: string | undefined;
}

export interface CallOptions {
  /**
   * The member making the call (their user id). Default: nobody signed in, who reaches only the
   * paths the app declares public (`Access.declare`), as on Executor; anything else answers 401.
   */
  readonly as?: string | undefined;
}

export interface TestApp {
  /** An HTTP request to the app, as `as`. */
  readonly fetch: (
    input: string | Request,
    options?: CallOptions & { readonly init?: RequestInit | undefined },
  ) => Effect.Effect<Response>;
  /**
   * The tools the app's MCP server lists to `as`, every page of them, as an agent sees them. A
   * part whose tools are read from the catalog a listing kept (GraphQL, OpenAPI) needs one listing
   * before its first call, as on Executor.
   */
  readonly listTools: (options?: CallOptions) => Effect.Effect<ReadonlyArray<ListedTool>>;
  /**
   * What Executor would be told before calling the tool `name` with `args` for `as`: `"ask"` (ask
   * the person first), `"allow"` (no ask), or `null` (Executor's default), from the approval
   * function of the part that serves it. Nothing is called.
   */
  readonly approval: (
    name: string,
    args: unknown,
    options?: CallOptions,
  ) => Effect.Effect<"ask" | "allow" | null>;
  /** The skills the app's MCP server lists to `as`, every page of them, as an agent sees them. */
  readonly listSkills: (options?: CallOptions) => Effect.Effect<ReadonlyArray<ListedSkill>>;
  /** Read one file of a served skill by its URI, such as `skill://refunds/SKILL.md`, as `as`. */
  readonly readSkill: (uri: string, options?: CallOptions) => Effect.Effect<SkillFile>;
  /** Call one of the app's tools over its MCP server. Answers questions with `answers`. */
  readonly callTool: (
    name: string,
    args: unknown,
    options?: CallOptions & {
      readonly answers?: Readonly<Record<string, unknown>> | undefined;
      readonly requestState?: string | undefined;
    },
  ) => Effect.Effect<ToolCall>;
  /** Move the clock forward and run everything that came due, until the app is quiet. */
  readonly advance: (duration: Duration.Input) => Effect.Effect<void>;
  /** Run everything due now, until the app is quiet: nothing due, and no catalog refreshing in the background. */
  readonly settle: Effect.Effect<void>;
  /** The app's database. */
  readonly sql: SqlClient.SqlClient;
  /** Everything the app has logged so far, oldest first. */
  readonly logs: Effect.Effect<ReadonlyArray<LogLine>>;
  /**
   * Every event the app has emitted (`Events`), oldest first, as Executor would take them: a
   * test takes none, so they stay. An emit rolled back with its transaction is not here.
   */
  readonly events: Effect.Effect<ReadonlyArray<EmittedTestEvent>>;
  /**
   * Fire the app's account hooks as Executor does. `link` runs the account's check (through
   * `http`) and runs `onLink` with the external id it returned. `unlink` runs `onUnlink` while the
   * token still works, then ends the link: the account answers `NotLinked` after it. `account` is
   * `"<account>"` for an `app` account or `"<account>:<userId>"` for a member's, and must be in
   * `tokens`; the hook sees its `label` there (default "Default"). A hook has 30 seconds, as on
   * Executor. Fails as the hook failed. As on Executor, a check that answers `unauthorized` or
   * `forbidden` refuses the link with {@link AccountCheckRefused}, runs no hook and leaves the
   * account unlinked; any other answer links, and `link` returns it.
   */
  readonly link: (account: string, options?: HookOptions) => Effect.Effect<AccountProfile, unknown>;
  readonly unlink: (account: string, options?: HookOptions) => Effect.Effect<void, unknown>;
  /**
   * Ends the link as Executor does the moment a person unlinks or replaces it, before its
   * `onUnlink` has run: the account is no longer listed, by `.all`, `.of` or a many slot. Its hook
   * still runs with `unlink`, later, as on Executor.
   */
  readonly endLink: (account: string) => Effect.Effect<void>;
  /** As after a deploy: `onLink` with `cause: "deploy"` for every linked account. */
  readonly redeploy: Effect.Effect<void, unknown>;
  /** As when a member leaves: every account they linked is unlinked, hook first. */
  readonly leave: (userId: string) => Effect.Effect<void, unknown>;
}

/** `link` refused the account, as Executor does when its check says the credential is refused. */
export class AccountCheckRefused extends Schema.TaggedError<AccountCheckRefused>()(
  "AccountCheckRefused",
  { account: Schema.String, kind: Schema.String, message: Schema.String },
) {}

export interface HookOptions {
  /** Why the hook fires. Default: `link` for `link`, `unlink` for `unlink`. */
  readonly cause?: "link" | "deploy" | "unlink" | "removed" | undefined;
  /** The account's id at the provider, as its check would return. Default: none. */
  readonly externalId?: string | undefined;
  /** The delivery's id; repeat one to stand for a retried delivery. Default: a fresh one. */
  readonly id?: string | undefined;
}

const ok = <A>(value: A): Result<A> => ({ ok: true, value });
const fail = (reason: string, message: string): Result<never> => ({
  ok: false,
  error: { reason, message },
});

/**
 * The test's files, in memory. Each file is kept as the chunks it was written in, joined only
 * when it is read whole, so appending and streaming stay linear in the file's size.
 */
const memoryFiles = (): HostFiles => {
  const files = new Map<string, { chunks: Array<Uint8Array>; size: number }>();
  const directories = new Set<string>(["/"]);
  const parent = (file: string) => file.slice(0, file.lastIndexOf("/")) || "/";
  const info = (file: string): Result<FileInfo> =>
    directories.has(file)
      ? ok({ type: "Directory", size: 0, mtime: null })
      : files.has(file)
        ? ok({ type: "File", size: files.get(file)!.size, mtime: null })
        : fail("NotFound", file);
  const whole = (file: string): Uint8Array => {
    const entry = files.get(file)!;
    if (entry.chunks.length === 1) return entry.chunks[0]!;
    const joined = new Uint8Array(entry.size);
    let at = 0;
    for (const chunk of entry.chunks) {
      joined.set(chunk, at);
      at += chunk.length;
    }
    entry.chunks = [joined];
    return joined;
  };
  return {
    read: async (file) => (files.has(file) ? ok(whole(file).slice()) : fail("NotFound", file)),
    stream: async (file, options) => {
      const entry = files.get(file);
      if (entry === undefined) return fail("NotFound", file);
      const start = options?.offset ?? 0;
      const end = Math.min(
        entry.size,
        options?.length === undefined ? entry.size : start + options.length,
      );
      const pieces: Array<Uint8Array> = [];
      let at = 0;
      for (const chunk of entry.chunks) {
        const from = Math.max(start - at, 0);
        const to = Math.min(end - at, chunk.length);
        if (to > from) pieces.push(chunk.slice(from, to));
        at += chunk.length;
      }
      return ok(
        new ReadableStream<Uint8Array>({
          pull: (controller) => {
            const next = pieces.shift();
            if (next === undefined) controller.close();
            else controller.enqueue(next);
          },
        }),
      );
    },
    write: async (file, data, options) => {
      if (!directories.has(parent(file))) return fail("NotFound", parent(file));
      if (options?.exclusive === true && files.has(file)) return fail("AlreadyExists", file);
      const entry =
        options?.append === true && files.has(file)
          ? files.get(file)!
          : { chunks: new Array<Uint8Array>(), size: 0 };
      const add = (chunk: Uint8Array) => {
        entry.chunks.push(chunk.slice());
        entry.size += chunk.length;
      };
      if (data instanceof Uint8Array) add(data);
      else {
        const reader = data.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          add(value);
        }
      }
      files.set(file, entry);
      return ok(null);
    },
    stat: async (file) => info(file),
    list: async (dir) => {
      if (!directories.has(dir)) return fail("NotFound", dir);
      const prefix = dir === "/" ? "/" : `${dir}/`;
      const names = new Set<string>();
      for (const key of [...files.keys(), ...directories]) {
        if (key !== dir && key.startsWith(prefix))
          names.add(key.slice(prefix.length).split("/")[0]!);
      }
      return ok([...names].sort());
    },
    makeDirectory: async (dir) => {
      let current = "";
      for (const part of dir.split("/").filter(Boolean)) {
        current += `/${part}`;
        directories.add(current);
      }
      return ok(null);
    },
    copy: async (from, to) => {
      if (!files.has(from)) return fail("NotFound", from);
      const source = files.get(from)!;
      files.set(to, { chunks: [...source.chunks], size: source.size });
      return ok(null);
    },
    rename: async (from, to) => {
      if (!files.has(from)) return fail("NotFound", from);
      files.set(to, files.get(from)!);
      files.delete(from);
      return ok(null);
    },
    remove: async (file) =>
      files.delete(file) || directories.delete(file) ? ok(null) : fail("NotFound", file),
  };
};

const parseEntry = (entry: string): AccountRef => {
  const mark = entry.lastIndexOf("#");
  const base = mark === -1 ? entry : entry.slice(0, mark);
  const separator = base.indexOf(":");
  const ref: AccountRef =
    separator === -1
      ? { name: base, owner: { kind: "app" } }
      : {
          name: base.slice(0, separator),
          owner: { kind: "user", userId: base.slice(separator + 1) },
        };
  return { ...ref, accountId: mark === -1 ? `test:${entry}` : entry.slice(mark + 1) };
};

const capabilities = (
  options: Options,
  tokens: Map<string, string | TestCredential>,
  ended: ReadonlySet<string>,
): HostCapabilities => {
  const rejected = new Set<string>();
  const ownerKey = (account: AccountRef) =>
    account.owner.kind === "app" ? account.name : `${account.name}:${account.owner.userId}`;
  const key = (account: AccountRef) => {
    const owned = ownerKey(account);
    const one = account.accountId === undefined ? undefined : `${owned}#${account.accountId}`;
    if (one !== undefined && tokens.has(one)) return one;
    if (tokens.has(owned)) return owned;
    const named = [...tokens.keys()].filter((entry) => entry.startsWith(`${owned}#`));
    return named.length === 1 ? (named[0] ?? owned) : owned;
  };
  const credential = (entry: string): TestCredential | undefined => {
    const value = tokens.get(entry);
    return typeof value === "string" ? { token: value } : value;
  };
  return {
    accounts: {
      token: async (account): Promise<Result<AccountCredential>> => {
        const found = credential(key(account));
        if (found === undefined) return fail("NotLinked", `${key(account)} is not linked`);
        if (rejected.has(key(account)))
          return fail("NeedsReconnection", `${key(account)} needs to be reconnected`);
        const methods = Object.keys(
          Accounts.declarations.find((declaration) => declaration.name === account.name)?.provider
            .auth ?? {},
        );
        const method = found.method ?? methods[0];
        if (method === undefined)
          return fail("Unavailable", `The provider of ${key(account)} declares no sign-in method`);
        return ok({
          method,
          label: found.label ?? "Default",
          token: found.token,
          fields: found.fields ?? {},
          expiresAt: found.expiresAt ?? null,
          scopes: found.scopes ?? [],
        });
      },
      owners: async (name): Promise<Result<ReadonlyArray<AccountOwnerEntry>>> =>
        ok(
          [...tokens.keys()].flatMap((entry): ReadonlyArray<AccountOwnerEntry> => {
            const ref = parseEntry(entry);
            if (ref.name !== name || ended.has(entry)) return [];
            const label = credential(entry)?.label;
            return [
              {
                owner: ref.owner,
                label: label ?? (ref.owner.kind === "app" ? "Default" : ref.owner.userId),
                accountId: ref.accountId,
              },
            ];
          }),
        ),
      list: async (name, owner): Promise<Result<AccountList>> =>
        ok({
          accounts: [...tokens.keys()].flatMap((entry) => {
            const ref = parseEntry(entry);
            if (
              ended.has(entry) ||
              ref.name !== name ||
              ownerKey(ref) !== ownerKey({ name, owner })
            )
              return [];
            return [
              {
                accountId: ref.accountId ?? `test:${entry}`,
                label: credential(entry)?.label ?? ref.accountId ?? entry,
              },
            ];
          }),
          url: `https://executor.test/accounts/${name}`,
        }),
      rejected: async (account) => {
        rejected.add(key(account));
        return ok({ renewed: false });
      },
    },
    settings: {
      read: async () => ok({ values: { ...options.settings }, version: "test", url: null }),
    },
    files: memoryFiles(),
    clock: { setWake: async () => {} },
    telemetry: { export: async () => {} },
  };
};

const loadMigrations = (folder: URL | string | undefined) =>
  Effect.promise(async () => {
    const record: Record<string, Effect.Effect<void, unknown, SqlClient.SqlClient>> = {};
    if (folder === undefined) return record;
    const dir = folder instanceof URL ? fileURLToPath(folder) : folder;
    for (const file of readdirSync(dir).sort()) {
      const name = migrationKey(file);
      if (name === undefined) continue;
      const full = path.join(dir, file);
      record[name] = file.endsWith(".sql")
        ? sqlMigrationByStatement(readFileSync(full, "utf8"))
        : (
            (await import(pathToFileURL(full).href)) as {
              default: Effect.Effect<void, unknown, SqlClient.SqlClient>;
            }
          ).default;
    }
    return record;
  });

const mcpBody = (method: string, params: Record<string, unknown>) =>
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
        "io.modelcontextprotocol/clientInfo": { name: "apps/testing", version: "1" },
      },
    },
  });

interface McpToolResult {
  readonly resultType?: string;
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
  readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
  readonly inputRequests?: Readonly<
    Record<string, { readonly params?: { readonly message?: string } }>
  >;
  readonly requestState?: string;
}

/** Build the app for a test. Its resources close with the surrounding scope. */
export const make = (
  app: Layer.Layer<never, unknown, unknown>,
  options: Options = {},
): Effect.Effect<TestApp, never, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const startAt = options.now ?? Date.now();
    yield* TestClock.setTime(startAt instanceof Date ? startAt.getTime() : startAt);
    const clock = yield* Clock.Clock;
    const testClockForEveryFiber = Layer.succeed(Clock.Clock, clock);
    const SqliteNode = yield* sqliteNode;
    const sqlContext = yield* Layer.buildWithScope(
      SqliteNode.layer({ filename: options.database ?? ":memory:" }),
      scope,
    ).pipe(Effect.orDie);
    const sqlLayer = Layer.succeedContext(sqlContext);
    const migrations = yield* loadMigrations(options.migrations);
    setSourceFiles(options.source === undefined ? {} : appSourceFiles(options.source));
    const lines: Array<LogLine> = [];
    const print = options.print ?? "errors";
    const capture = Logger.make((log) => {
      const message = (Array.isArray(log.message) ? log.message : [log.message])
        .map((part) => (typeof part === "string" ? part : Inspectable.toStringUnknown(part)))
        .join(" ");
      const cause = log.cause.reasons.length === 0 ? undefined : Cause.pretty(log.cause);
      const line: LogLine = { time: log.date.getTime(), level: log.logLevel, message, cause };
      lines.push(line);
      const severe = log.logLevel === "Error" || log.logLevel === "Fatal";
      if (print === "all" || (print === "errors" && severe)) {
        console.error(`[app ${line.level}] ${message}${cause === undefined ? "" : `\n${cause}`}`);
      }
    });
    yield* Migrator.make({})({
      loader: Migrator.fromRecord(migrations),
      table: "apps_migrations",
    }).pipe(Effect.provide(sqlLayer), Effect.orDie);

    const linked = new Map(Object.entries(options.tokens ?? {}));
    const ended = new Set<string>();
    const host = capabilities(options, linked, ended);
    const cluster = SingleRunner.layer({
      shardingConfig: { shardsPerGroup: 1, entityMessagePollInterval: Duration.minutes(10) },
    }).pipe(
      Layer.provide([sqlLayer, Digest.layerWebCrypto, testClockForEveryFiber]),
      Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnvRecord({}))),
    );
    const platform = Layer.mergeAll(
      ClusterWorkflowEngine.layer.pipe(Layer.provideMerge(cluster)),
      sqlLayer,
      HttpRouter.layer,
      options.http === undefined
        ? FetchHttpClient.layer
        : Layer.succeed(HttpClient.HttpClient, options.http),
      KeyValueStore.layerSql({ table: "apps_key_value" }).pipe(Layer.provide(sqlLayer)),
      Files.layer(host.files),
      Layer.succeed(Host, {
        capabilities: host,
        appId: "test",
        appUrl: options.appUrl ?? "http://app.test",
      }),
      ConfigProvider.layer(Settings.configProvider({ ...options.settings }, null)),
      Layer.succeed(DurableClock.InMemoryThreshold, Duration.zero),
      Logger.layer([capture]),
      testClockForEveryFiber,
    );
    const context = (yield* Layer.buildWithScope(
      app.pipe(Layer.provideMerge(platform)) as Layer.Layer<unknown, unknown, never>,
      scope,
    ).pipe(Effect.orDie)) as Context.Context<
      HttpRouter.HttpRouter | SqlClient.SqlClient | Sharding.Sharding | HttpClient.HttpClient
    >;
    const handler = HttpEffect.toWebHandlerWith(context)(
      Context.get(context, HttpRouter.HttpRouter).asHttpEffect() as never,
    ) as (request: Request) => Promise<Response>;
    const sql = Context.get(context, SqlClient.SqlClient);
    const sharding = Context.get(context, Sharding.Sharding);

    const withCaller = (request: Request, as: string | undefined) => {
      const headers = new Headers(request.headers);
      headers.delete(IDENTITY_HEADER);
      if (as !== undefined) {
        const identity: CallerIdentity = { user: { id: as }, organization: { id: "local" } };
        headers.set(IDENTITY_HEADER, JSON.stringify(identity));
      }
      return new Request(request, { headers });
    };
    const fetch: TestApp["fetch"] = (input, callOptions) => {
      const request =
        typeof input === "string"
          ? new Request(new URL(input, "http://app.test"), callOptions?.init)
          : input;
      if (
        callOptions?.as === undefined &&
        !isPublic(Access.declarations.public, new URL(request.url).pathname)
      )
        return Effect.succeed(new Response("Sign in to reach this app", { status: 401 }));
      return Effect.promise((signal) =>
        handler(
          new Request(withCaller(request, callOptions?.as), {
            signal: AbortSignal.any([request.signal, signal]),
          }),
        ),
      );
    };

    const realPause = Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, 5)));
    const quiet = Effect.suspend(
      () =>
        sql<{
          n: number;
        }>`SELECT count(*) AS n FROM cluster_messages WHERE processed = 0 AND (deliver_at IS NULL OR deliver_at <= ${clock.currentTimeMillisUnsafe()})`,
    ).pipe(Effect.map((rows) => rows[0]!.n === 0 && CatalogStore.backgroundRefreshes() === 0));
    const settle = Effect.gen(function* () {
      let quietRounds = 0;
      for (let round = 0; round < 400 && quietRounds < 3; round++) {
        yield* sharding.pollStorage;
        yield* realPause;
        quietRounds = (yield* quiet) ? quietRounds + 1 : 0;
      }
    }).pipe(Effect.orDie);

    const refOf = parseEntry;
    const hook = (kind: "linked" | "unlinking", account: string, hookOptions?: HookOptions) =>
      Effect.gen(function* () {
        const entry = linked.get(account);
        if (entry === undefined)
          return yield* Effect.die(
            new Error(
              `${account} is not linked: a hook fires only for a linked account, so add it to tokens`,
            ),
          );
        const ref = refOf(account);
        const label = (typeof entry === "string" ? undefined : entry.label) ?? "Default";
        let externalId = hookOptions?.externalId ?? null;
        let profile: AccountProfile = { status: "unchecked" };
        if (kind === "linked" && hookOptions?.externalId === undefined) {
          profile = yield* Accounts.runCheck(ref);
          if (profile.status === "ok") externalId = profile.info["externalId"] ?? null;
          const refusing: ReadonlyArray<AccountCheckKind> = ["unauthorized", "forbidden"];
          if (
            profile.status === "failed" &&
            (hookOptions?.cause ?? "link") === "link" &&
            refusing.includes(profile.kind)
          ) {
            linked.delete(account);
            return yield* new AccountCheckRefused({
              account,
              kind: profile.kind,
              message: profile.message,
            });
          }
        }
        yield* Accounts.runHooks(
          {
            id: hookOptions?.id ?? crypto.randomUUID(),
            kind,
            cause: hookOptions?.cause ?? (kind === "linked" ? "link" : "unlink"),
            account: { ...ref, accountId: ref.accountId ?? `test:${account}`, label, externalId },
          },
          externalId,
        ).pipe(Effect.timeout(Duration.seconds(30)));
        return profile;
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (kind !== "unlinking") return;
            linked.delete(account);
            ended.delete(account);
          }),
        ),
        Effect.provide(context),
      );
    const every = (
      accounts: ReadonlyArray<string>,
      run: (account: string) => Effect.Effect<void, unknown>,
    ) =>
      Effect.flatMap(
        Effect.forEach(accounts, (account) => Effect.exit(run(account))),
        (exits) => {
          const failed = exits.find(Exit.isFailure);
          return failed === undefined ? Effect.void : Effect.failCause(failed.cause);
        },
      );

    const listTools = (callOptions?: CallOptions) =>
      Effect.gen(function* () {
        const tools: Array<ListedTool> = [];
        let cursor: string | undefined;
        do {
          const response = yield* fetch(
            new Request("http://app.test/mcp", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
                "mcp-protocol-version": "2026-07-28",
                "mcp-method": "tools/list",
              },
              body: mcpBody("tools/list", cursor === undefined ? {} : { cursor }),
            }),
            { as: callOptions?.as },
          );
          if (response.status === 401)
            return yield* Effect.die(
              new Error(
                `tools/list: nobody is signed in, and Executor refuses a listing with no caller. Pass { as: "<user id>" }.`,
              ),
            );
          const reply = (yield* Effect.promise(() => response.json())) as {
            readonly result?: {
              readonly tools: ReadonlyArray<{
                readonly name: string;
                readonly description?: string;
                readonly inputSchema?: unknown;
                readonly outputSchema?: unknown;
                readonly annotations?: Record<string, unknown>;
                readonly _meta?: Record<string, unknown>;
              }>;
              readonly nextCursor?: string;
            };
            readonly error?: { readonly message: string };
          };
          if (reply.result === undefined)
            return yield* Effect.die(new Error(reply.error?.message ?? "no result"));
          for (const tool of reply.result.tools)
            tools.push({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema,
              outputSchema: tool.outputSchema,
              annotations: tool.annotations ?? {},
              meta: tool._meta ?? {},
            });
          cursor = reply.result.nextCursor;
        } while (cursor !== undefined);
        return tools;
      });

    const approval = (name: string, args: unknown, callOptions?: CallOptions) =>
      Effect.gen(function* () {
        const response = yield* fetch(
          new Request("http://app.test/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": "executor/approval",
            },
            body: mcpBody("executor/approval", { name, arguments: args }),
          }),
          { as: callOptions?.as },
        );
        if (response.status === 401)
          return yield* Effect.die(
            new Error(
              `${name}: nobody is signed in, and Executor asks no approval with no caller. Pass { as: "<user id>" }.`,
            ),
          );
        const reply = (yield* Effect.promise(() => response.json())) as {
          readonly result?: { readonly approval?: "ask" | "allow" | null };
          readonly error?: { readonly message: string };
        };
        if (reply.result === undefined)
          return yield* Effect.die(new Error(reply.error?.message ?? "no result"));
        return reply.result.approval ?? null;
      });

    const mcpAnswer = (
      method: string,
      params: Record<string, unknown>,
      callOptions?: CallOptions,
    ) =>
      Effect.gen(function* () {
        const response = yield* fetch(
          new Request("http://app.test/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": method,
              ...(typeof params.uri === "string" ? { "mcp-name": params.uri } : {}),
            },
            body: mcpBody(method, params),
          }),
          { as: callOptions?.as },
        );
        if (response.status === 401)
          return yield* Effect.die(
            new Error(
              `${method}: nobody is signed in, and Executor refuses a request with no caller. Pass { as: "<user id>" }.`,
            ),
          );
        const reply = (yield* Effect.promise(() => response.json())) as {
          readonly result?: Record<string, unknown>;
          readonly error?: { readonly message: string };
        };
        if (reply.result === undefined)
          return yield* Effect.die(new Error(`${method}: ${reply.error?.message ?? "no result"}`));
        return reply.result;
      });

    const listSkills = (callOptions?: CallOptions) =>
      Effect.gen(function* () {
        const skills: Array<ListedSkill> = [];
        let cursor: string | undefined;
        do {
          const result = (yield* mcpAnswer(
            "skills/list",
            cursor === undefined ? {} : { cursor },
            callOptions,
          )) as {
            readonly skills: ReadonlyArray<{
              readonly uri: string;
              readonly frontmatter?: Record<string, unknown>;
              readonly resources?:
                | ReadonlyArray<{
                    readonly uri: string;
                    readonly size: number;
                    readonly digest: string;
                  }>
                | "dynamic";
            }>;
            readonly nextCursor?: string;
          };
          for (const skill of result.skills)
            skills.push({
              uri: skill.uri,
              frontmatter: skill.frontmatter ?? {},
              files: Array.isArray(skill.resources)
                ? skill.resources.map(({ uri, size, digest }) => ({ uri, size, digest }))
                : [],
            });
          cursor = result.nextCursor;
        } while (cursor !== undefined);
        return skills;
      });

    const readSkill = (uri: string, callOptions?: CallOptions) =>
      Effect.gen(function* () {
        const result = (yield* mcpAnswer("resources/read", { uri }, callOptions)) as {
          readonly contents: ReadonlyArray<{
            readonly uri: string;
            readonly mimeType?: string;
            readonly text?: string;
            readonly blob?: string;
          }>;
        };
        const content = result.contents[0];
        if (content === undefined)
          return yield* Effect.die(new Error(`resources/read: ${uri} answered no contents`));
        return {
          uri: content.uri,
          mimeType: content.mimeType,
          text: content.text,
          bytes:
            content.blob === undefined
              ? undefined
              : Uint8Array.from(atob(content.blob), (char) => char.charCodeAt(0)),
        };
      });

    return {
      fetch,
      listTools,
      approval,
      listSkills,
      readSkill,
      callTool: (name, args, callOptions) =>
        Effect.gen(function* () {
          const before = lines.length;
          const params: Record<string, unknown> = { name, arguments: args };
          if (callOptions?.answers !== undefined) params["inputResponses"] = callOptions.answers;
          if (callOptions?.requestState !== undefined)
            params["requestState"] = callOptions.requestState;
          const response = yield* fetch(
            new Request("http://app.test/mcp", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                accept: "application/json, text/event-stream",
                "mcp-protocol-version": "2026-07-28",
                "mcp-method": "tools/call",
                "mcp-name": name,
              },
              body: mcpBody("tools/call", params),
            }),
            { as: callOptions?.as },
          );
          if (response.status === 401)
            return yield* Effect.die(
              new Error(
                `${name}: nobody is signed in, and Executor refuses a tool call with no caller. Pass { as: "<user id>" }.`,
              ),
            );
          const reply = (yield* Effect.promise(() => response.json())) as {
            readonly result?: McpToolResult;
            readonly error?: { readonly message: string };
          };
          if (reply.result === undefined)
            return yield* Effect.die(new Error(reply.error?.message ?? "no result"));
          const result = reply.result;
          const questions: Record<string, { readonly message: string }> = {};
          for (const [key, request] of Object.entries(result.inputRequests ?? {})) {
            questions[key] = { message: request.params?.message ?? "" };
          }
          return {
            resultType: result.resultType ?? "complete",
            isError: result.isError === true,
            structured: result.structuredContent,
            text: result.content?.find((block) => block.type === "text")?.text,
            questions,
            requestState: result.requestState,
            errors: lines
              .slice(before)
              .filter((line) => line.level === "Error" || line.level === "Fatal")
              .map((line) => line.cause ?? line.message),
          } satisfies ToolCall;
        }),
      advance: (duration) => Effect.andThen(TestClock.adjust(duration), settle),
      settle,
      sql,
      logs: Effect.sync(() => [...lines]),
      events: Effect.gen(function* () {
        const present = yield* sql<{
          n: number;
        }>`SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ${Events.OUTBOX}`;
        if ((present[0]?.n ?? 0) === 0) return [];
        const rows = yield* sql<{
          name: string;
          event_id: string;
          occurred_at: number;
          data: string;
          member: string | null;
        }>`SELECT name, event_id, occurred_at, data, member FROM ${sql(Events.OUTBOX)} ORDER BY seq`;
        return rows.map((row) => ({
          name: row.name,
          id: row.event_id,
          occurredAt: row.occurred_at,
          data: JSON.parse(row.data) as unknown,
          member: row.member,
        }));
      }).pipe(Effect.orDie),
      link: (account, hookOptions) => hook("linked", account, hookOptions),
      unlink: (account, hookOptions) => hook("unlinking", account, hookOptions),
      endLink: (account) => Effect.sync(() => void ended.add(account)),
      redeploy: Effect.suspend(() =>
        every(
          [...linked.keys()].filter((account) => !ended.has(account)),
          (account) => hook("linked", account, { cause: "deploy" }),
        ),
      ),
      leave: (userId) =>
        Effect.suspend(() =>
          every(
            [...linked.keys()].filter((account) => {
              const owner = parseEntry(account).owner;
              return owner.kind === "user" && owner.userId === userId;
            }),
            (account) => hook("unlinking", account),
          ),
        ),
    } satisfies TestApp;
  });
