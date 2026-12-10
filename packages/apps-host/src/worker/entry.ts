import type { PageVendorSet } from "./page-built-in.ts";
import { APPROVAL_LIFETIME_MS } from "../contracts/approval-lifetime.ts";
import {
  copySubrequests,
  type CopySubrequestLimits,
  defaultHostLimits,
  subrequestBudgetReason,
} from "../contracts/limits.ts";
import { fileCallUrl } from "../stores/file-paths.ts";
import { filesLedger } from "../stores/files-ledger.ts";
import { filesLock } from "../stores/files-lock.ts";

type FilesChange = "write" | "copy" | "change";

interface FilesBegun {
  readonly hold: string;
  readonly ticket: string | null;
  readonly room: number | null;
}
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import type {
  DurableObjectState,
  Fetcher,
  FixedLengthStream as FixedLengthStreamType,
  WebSocketPair as WebSocketPairType,
  WorkerLoader,
  WorkerStub,
} from "@cloudflare/workers-types";
import {
  APP_CLASS,
  CALL_HEADER,
  CONTRACT_VERSION,
  EVENTS_PER_ANSWER,
  EVENT_RETENTION_MS,
  IDENTITY_HEADER,
  type CallContext,
  type CallerIdentity,
  type AppDescription,
  type AppEnv,
  type AppObject,
  type ContractError,
  type MigrateResult,
  type AppEntrypoint,
  type AccountEvent,
  type AccountEventResult,
  type AccountCredential,
  type AccountProfile,
  type AccountRef,
  type HostCall,
  type CheckResult,
  type FileInfo,
  type HostAccounts,
  type HostSettings,
  START_FAILURE_HEADER,
  type AppStatus,
  type StartFailure,
  type Result,
  type EmittedEvent,
  type Settled,
  type TelemetryBatch,
} from "../../../apps-next/src/contract.ts";
import { CapabilityPaths } from "../contracts/capability-paths.ts";
import { appCode } from "./app-code.ts";
import { checkIcon, dataBytes, ICON_BYTES } from "./icon-check.ts";
import {
  BODY_FRAMES_HEADER,
  BODY_LENGTH_HEADER,
  completeFrame,
  cutFrame,
  dataFrame,
} from "../contracts/body-frames.ts";
import {
  APP_AUTHORIZATION_HEADER,
  AUTHORIZATION_WITHHELD_HEADER,
  AUTHORIZATION_WITHHELD_MESSAGE,
  APP_DEFECT_HEADER,
  APP_FAILURE_HEADER,
  appFailureOf,
  type AppFailure,
  type AppDefect,
  decodeAppDefect,
  unknownMigrationsMessage,
  type HostRestart,
  PLATFORM_STOP_HEADER,
  HOST_FAILURE_HEADER,
  PlatformStopped,
  platformStopFrame,
  platformStops,
  type PlatformStopReport,
  buildOwnerHeader,
  HostPaths,
  type BuildOutcome,
  type RecordsHealth,
  type RecordsRequest,
  type PreparedBuild,
  type RunningBuild,
  type StoredBuild,
  PINS_HEADER,
  type CallPins,
} from "../contracts/host-api.ts";
import { isPrivateHostname } from "@executor-js/utils/url-policy";
import {
  isNamedOwner,
  parseNamedOrganizations,
  type NamedOrganizations,
} from "@executor-js/sdk/named-organizations";
import { Effect, Schedule, Semaphore } from "effect";
import { memoryPublicRateLimit, type Admission } from "../node/rate-limit.ts";
import {
  accountHookLimits,
  cloudPublicRateLimits,
  suspendedHostRecheck,
} from "../contracts/limits.ts";
import { buildApp, type ShippedVendorSet } from "./build.ts";
import { requireMachineBindings } from "./machine-bindings.ts";
import {
  type Invocation,
  type InvocationKind,
  type InvocationOutcome,
  type InvocationStart,
  OUTCOME_UNKNOWN,
  parseRunKey,
  READ_LIMITS,
  Records,
  RETENTION,
} from "./records.ts";

export interface Environment {
  readonly AUTH: string;
  readonly APPS: { getByName(name: string): AppHostStub };
  readonly WAKES?: { getByName(name: string): WakeBookStub };
  readonly STARTS?: { getByName(name: string): StartGateStub };
  readonly LOADER: WorkerLoader;
  readonly LOADER_NAMED: boolean;
  readonly CONTROL: Fetcher;
  readonly PAGE_VENDOR?: PageVendorSet | null | undefined;
  readonly PAGE_MODE?: "files" | "surface" | "surface-then-files" | undefined;
  readonly SHIPPED_VENDOR?: ReadonlyArray<ShippedVendorSet>;
  readonly WAKE_LIMIT_PER_HOUR: number;
  readonly WAKE_SPACING_MS: number;
  readonly LOADED_APPS_LIMIT?: number;
  readonly STARTS_AT_ONCE: number;
  readonly ON_CLOUDFLARE?: boolean;
  readonly APP_CPU_MS?: number;
  readonly APP_COPY_SUBREQUESTS?: CopySubrequestLimits | null;
  readonly READS_LEAVE_COPY_FOR_TEST?: boolean;
  readonly PLATFORM_SUBREQUESTS_FOR_TEST?: number | null;
  readonly PROBE_COPY_FOR_TEST?: "forged" | "unanswered" | null;
  readonly SET_WAKE_PAUSE_FOR_TEST?: { readonly beyondMs: number; readonly pauseMs: number } | null;
  readonly SET_WAKE_LATE_FOR_TEST?: { readonly beyondMs: number; readonly lateMs: number } | null;
  readonly ALARM_PAUSE_AFTER_SETTLE_FOR_TEST_MS?: number;
  readonly APP_FILE_WRITE_BYTES?: number;
  readonly APP_FILE_APP_BYTES?: number;
  readonly FIRST_RESPONSE_MS: number;
  readonly IDLE_GAP_MS?: number;
  readonly IDLE_HOLD_MS?: number;
  readonly DATABASE_BYTES_LIMIT: number;
  readonly RECORDS_BYTES_LIMIT?: number;
  readonly MEASURES_USAGE?: boolean;
  readonly FAILED_TOUCHES_FOR_TEST?: number;
  readonly ANSWERS_LOST_FOR_TEST?: number;
  readonly ANSWERS_EMPTIED_FOR_TEST?: number;
  readonly CLOSES_LOST_FOR_TEST?: number;
  readonly ABORT_CALL_FOR_TEST?:
    | "before-begin"
    | "after-begin"
    | "listing-before-begin"
    | "request-before-begin"
    | "request-after-answer"
    | "";
  readonly ABORT_CALL_TIMES_FOR_TEST?: number;
  readonly NEW_ISOLATE_AFTER_STOP_FOR_TEST?: number;
  readonly WRONG_APP_BUILD_FOR_TEST?: number;
  readonly DEPLOY_PAUSE_FOR_TEST_MS?: number;
  readonly DEPLOY_ANSWER_LOST_FOR_TEST?: number;
  readonly DEPLOY_REJECTED_FOR_TEST?: number;
  readonly ALARM_DURING_CALLS_FOR_TEST_MS?: number;
  readonly ALARM_WRITES_FAILING_FOR_TEST_MS?: number;
  readonly SETTLE_FAILING_FOR_TEST?: number;
  readonly REMOVAL_MARK_FAILING_FOR_TEST?: number;
  readonly ADMITTED_FAILING_FOR_TEST?: number;
  readonly DATABASE_FULL_FOR_TEST_MS?: number;
  readonly SETTLE_LATE_FOR_TEST?: number;
  readonly WAKE_LATE_FOR_TEST?: number;
  readonly INGEST_FAILING_FOR_TEST?: number;
  readonly BEGIN_FAILING_FOR_TEST?: number;
  readonly RECORD_PRUNED_FOR_TEST?: number;
  readonly EVENTS_REFUSED_FOR_TEST?: number;
  readonly EVENTS_RETRY_FOR_TEST_MS?: number;
  readonly EVENTS_DROPPED_FOR_TEST?: number;
  readonly EVENTS_REFUSED_ON_FIRST_BUILD_FOR_TEST?: number;
  readonly CLEANUP_FAILING_FOR_TEST?: number;
  readonly FIRST_RESPONSE_CEILING_MS: number;
  readonly PUBLIC_FETCH: Fetcher;
  readonly APPS_PRIVATE_FETCH?: boolean;
  readonly APPS_ALLOWED_ORIGINS?: ReadonlyArray<string>;
  readonly EXECUTOR_APPS_PLATFORM_ORGANIZATIONS?: string;
}

interface StartOf {
  readonly start: InvocationStart;
  readonly startMs: number | null;
}

const startOf = (fresh: boolean, startMs: number | null): StartOf =>
  fresh ? { start: "cold", startMs } : { start: "warm", startMs: null };

interface StartGateStub {
  acquire(): Promise<string>;
  release(lease: string): Promise<void>;
}

const START_GATE = "starts";
const ADMITTED_FAILING_HEADER = "x-executor-test-fails-after-admission";
const START_LEASE_MS = 60_000;

interface Admitted {
  readonly fresh: boolean;
  readonly startedAt: number | null;
  readonly startMs: number | null;
}

class StartStopped extends Error {}

interface WakeBookStub {
  book(app: string, at: number | null): Promise<void>;
  forget(app: string): Promise<void>;
  start(
    active: ReadonlyArray<string>,
    restart?: HostRestart,
  ): Promise<{ readonly due: number; readonly later: number }>;
}

const WAKE_BOOK = "wakes";

interface AppHostStub {
  describe(app: string, build: string): Promise<Result<AppDescription>>;
  deploy(app: string, build: string, owner: string): Promise<Result<PreparedBuild>>;
  loseDeployAnswerForTest(): Promise<boolean>;
  rejectDeployForTest(): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  setWake(at: number | null, build?: string): Promise<void>;
  charge(): Promise<void>;
  probed(challenge: string): Promise<void>;
  remove(): Promise<Result<null>>;
  touch(missed?: { readonly failures: number; readonly error: string }): Promise<void>;
  stopCall(invocation: string): void;
  admitPublicWrite(address: string): Promise<Admission>;
  running(): Promise<RunningBuild | null>;
  accountEvents(): Promise<void>;
  restart(): Promise<Result<null>>;
  checkSetting(setting: string): Promise<Result<CheckResult>>;
  readProfile(account: AccountRef): Promise<Result<AccountProfile>>;
  checkCredential(
    account: AccountRef,
    credential: AccountCredential,
  ): Promise<Result<AccountProfile>>;
  tokenContext(
    invocation: string | null,
    account: AccountRef,
  ): Promise<{
    readonly hostCaller: string | null;
    readonly pins: CallPins | null;
    readonly hostCall: string;
    readonly delivering: string | null;
    readonly checking: boolean;
  }>;
  ingest(batch: TelemetryBatch): Promise<void>;
  facetUsage(usage: ReadonlyArray<FacetUsage>): Promise<void>;
  records(request: RecordsRequest): Promise<Result<unknown>>;
  broadcast(event: "change" | "deployed"): Promise<void>;
  deploymentRecorded(build: string | undefined): Promise<void>;
  letGoIfIdle(limit: number): Promise<boolean>;
  noteRestart(restart: HostRestart): Promise<void>;
  closeCall(invocation: string, stop: PlatformStopReport): Promise<boolean>;
  forgetEarlierProcess(): Promise<void>;
  filesBegin(kind: FilesChange): Promise<FilesBegun>;
  filesEnd(begun: FilesBegun, change: number | null): Promise<void>;
}

const SIZE_CHANGE_HEADER = "x-apps-files-size-change";

const FACET = "app";
const ACTIVE = "active-build";
const REMOVING = "removing";
const REMOVAL_RETRY_MS = 15_000;
const REMOVAL_RETRY_CAP_MS = 600_000;
const WAKE_WINDOW = "wake-window";
const WAKE_HELD = "wake-held-until";
const HOUR_MS = 60 * 60_000;

// external: one host Worker isolate runs every AppHost object of a workerd process, so this
// is the process's list of apps with a loaded facet, used to let the least recently used go.
const loadedApps = new Map<string, number>();
// external: vendor bundles are immutable and named by their content, so every app in this
// isolate may share the few it needs instead of fetching and parsing them again per cold start.
// Bounded by count and by the bundles' JSON size, so a few large sets cannot crowd a 128 MB isolate.
const VENDOR_CACHE_ENTRIES = 8;
const VENDOR_CACHE_BYTES = 32 * 1024 * 1024;
const vendorBundles = new Map<
  string,
  { readonly files: Readonly<Record<string, string>>; readonly bytes: number }
>();
// external: workerd refuses random values at module load, so the id of this workerd process is made on first use.
// oxlint-disable-next-line executor/no-module-level-mutable-state -- one id per workerd process, to tell a restarted process from this one
let thisProcess: string | undefined;
const processId = () => (thisProcess ??= crypto.randomUUID());
const LOADED_IN = "loaded-in";
const COPY_PROCESS_ENDED = "copy-process-ended";

type CopyStopCause =
  | "AfterDeploy"
  | "AfterIdle"
  | "AfterSettingsChange"
  | "AfterDatabaseFull"
  | "AfterLoadedAppsLimit"
  | "AfterSubrequests"
  | "AfterRemoval";

type CopyReason = CopyStopCause | "FirstStart" | "AfterRestart" | "ReasonUnknown";

const COPY_REASONS: Readonly<Record<CopyReason, string>> = {
  FirstStart: "No earlier copy of the app was loaded in this app host object.",
  AfterDeploy: "A new copy after the app was deployed again.",
  AfterIdle: "A new copy after the earlier one was let go while idle.",
  AfterSettingsChange: "A new copy after the app's settings changed.",
  AfterDatabaseFull:
    "A new copy after the earlier one was stopped because the app's database was full.",
  AfterLoadedAppsLimit:
    "A new copy after the earlier one was let go to keep the number of loaded apps within the limit.",
  AfterSubrequests:
    "A new copy after the earlier one was let go because it had made most of the outbound requests the platform allows one copy over its life.",
  AfterRemoval: "A new copy after the app was removed and deployed again.",
  AfterRestart:
    "A new copy after the process that held the earlier one ended: the app host restarted, or the platform restarted this app's host object.",
  ReasonUnknown:
    "A new copy, though this app host stopped no earlier one and no earlier process ended, so the reason is not known here.",
};
const FAILED_TOUCHES = "failed-touches-for-test";
const ALARM_WRITES_FAIL_UNTIL = "alarm-writes-fail-until-for-test";
const ALARM_WRITES_FAIL_FOR_WAKES_AHEAD_MS = 10_000;
const DATABASE_FULL_UNTIL = "database-full-until-for-test";
const ANSWERS_LOST = "answers-lost-for-test";
const ANSWERS_EMPTIED = "answers-emptied-for-test";
const CLOSES_LOST = "closes-lost-for-test";
const CALLS_ABORTED = "calls-aborted-for-test";
const BUILDS_GIVEN = "builds-given-for-test";

const wrongBuildMessage = (answered: string, wanted: string) =>
  `Build ${answered} answered for build ${wanted}, so the app host stopped that copy rather than let another build serve this version.`;
const BEGINS_FAILED = "begins-failed-for-test";
const RECORDS_PRUNED = "records-pruned-for-test";
const EVENTS_DROPPED_REPORTED = "events-dropped-reported-for-test";
const ADMISSION_KEEP_MS = 60 * 60_000;
const EVENTS_REFUSED = "events-refused-for-test";
const FIRST_BUILD_FOR_TEST = "first-build-for-test";
const AWAITING_RECORD = "deploy-awaiting-record";
const AWAITING_RECORD_MS = 10 * 60_000;
const BUILD_ASK_MS = 10_000;
const EVENTS_HELD = "events-held-for-record";
const NEW_ISOLATES = "new-isolates-for-test";
const DEPLOYING = "deploying";
const DEPLOY_ANSWERS = "deploy-answers-for-test";
const DEPLOYS_REJECTED = "deploys-rejected-for-test";
const DATABASE_AHEAD = "database-ahead";
const DEPLOY_ALIVE_EVERY_MS = 1_000;
const DEPLOY_DEAD_AFTER_MS = 3_000;

interface DeployMarker {
  readonly build: string;
  readonly until: number;
  readonly applied: ReadonlyArray<readonly [id: number, name: string]> | null;
}

interface DatabaseAhead {
  readonly build: string;
  readonly applied: ReadonlyArray<readonly [id: number, name: string]>;
  readonly at: number;
}

interface WakeWindow {
  readonly start: number;
  readonly count: number;
  readonly last: number;
}

const failure = (reason: string, message: string): { ok: false; error: ContractError } => ({
  ok: false,
  error: { reason, message },
});

const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  return error.cause === undefined ? error.message : `${error.message}: ${String(error.cause)}`;
};

export class Capabilities extends WorkerEntrypoint<Environment> {
  #app(): string {
    const props = (this.ctx as unknown as { readonly props: { readonly app: string } }).props;
    return props.app;
  }
  // external: workerd constructs an entrypoint for each session the copy opens through its binding, and a session is what Cloudflare charges the copy for; calls on what the session returns are not charged again.
  constructor(ctx: EntrypointContext, env: Environment) {
    super(ctx, env);
    countSession(env, ctx);
  }
  #control<A>(pathname: string, body: unknown): Promise<Result<A>> {
    return this.env.CONTROL.fetch(`https://control.internal${pathname}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then(
      async (response) =>
        response.ok
          ? ((await response.json()) as Result<A>)
          : failure("Unavailable", `The host could not answer (${response.status}).`),
      (error: unknown) => failure("Unavailable", describeError(error)),
    );
  }
  get accounts(): HostAccounts {
    const app = this.#app();
    return {
      token: async (account, use) => {
        const host = this.env.APPS.getByName(app);
        const context = await host.tokenContext(
          typeof use.invocation === "string" ? use.invocation : null,
          account,
        );
        return this.#control(CapabilityPaths.accounts(app, "token"), {
          account,
          use: { caller: use.caller, ...context },
        });
      },
      owners: (name) => this.#control(CapabilityPaths.accounts(app, "owners"), { name }),
      list: (name, owner) => this.#control(CapabilityPaths.accounts(app, "list"), { name, owner }),
      rejected: (account, token) =>
        this.#control(CapabilityPaths.accounts(app, "rejected"), { account, token }),
    };
  }
  get settings(): HostSettings {
    const app = this.#app();
    return { read: () => this.#control(CapabilityPaths.settings(app), {}) };
  }
  get files() {
    const app = this.#app();
    const control = this.env.CONTROL;
    const url = (operation: string, query: Record<string, string | boolean | number | undefined>) =>
      fileCallUrl(app, operation, query);
    const answer = async <A>(response: Response): Promise<Result<A>> =>
      (await response.json()) as Result<A>;
    const call = <A>(
      operation: string,
      query: Record<string, string | boolean | number | undefined>,
    ): Promise<Result<A>> =>
      control
        .fetch(url(operation, query), { method: "POST" })
        .then((response) => answer<A>(response as unknown as Response));
    const host = this.env.APPS.getByName(app);
    const counted = async (
      operation: string,
      query: Record<string, string | boolean | number | undefined>,
      init: { readonly method: string; readonly body?: Uint8Array | ReadableStream<Uint8Array> },
      kind: FilesChange,
    ): Promise<Result<null>> => {
      const begun = await host.filesBegin(kind);
      let response: Response;
      try {
        response = (await control.fetch(
          url(operation, begun.room === null ? query : { ...query, room: begun.room }),
          init as Parameters<Fetcher["fetch"]>[1],
        )) as unknown as Response;
      } catch (error) {
        await host.filesEnd(begun, null);
        throw error;
      }
      const change = response.headers.get(SIZE_CHANGE_HEADER);
      await host.filesEnd(begun, change === null ? 0 : Number(change));
      return answer<null>(response);
    };
    const bytes = async (
      path: string,
      range: { readonly offset?: number; readonly length?: number } = {},
    ): Promise<Result<Response>> => {
      const response = (await control.fetch(
        url("read", { path, offset: range.offset, length: range.length }),
      )) as unknown as Response;
      if (response.headers.get("x-apps-host-error") !== null)
        return (await response.json()) as Result<Response>;
      return { ok: true, value: response };
    };
    return {
      read: async (path: string): Promise<Result<Uint8Array>> => {
        const result = await bytes(path);
        return result.ok
          ? { ok: true, value: new Uint8Array(await result.value.arrayBuffer()) }
          : result;
      },
      stream: async (
        path: string,
        range?: { readonly offset?: number; readonly length?: number },
      ): Promise<Result<ReadableStream<Uint8Array>>> => {
        const result = await bytes(path, range);
        if (!result.ok) return result;
        const body = result.value.body;
        return { ok: true, value: body ?? new ReadableStream<Uint8Array>() };
      },
      write: async (
        path: string,
        data: Uint8Array | ReadableStream<Uint8Array>,
        options?: { readonly append?: boolean; readonly exclusive?: boolean },
      ): Promise<Result<null>> =>
        counted(
          "write",
          { path, append: options?.append, exclusive: options?.exclusive },
          { method: "PUT", body: data },
          "write",
        ),
      stat: (path: string) => call<FileInfo>("stat", { path }),
      list: (path: string) => call<ReadonlyArray<string>>("list", { path }),
      makeDirectory: (path: string, options?: { readonly recursive?: boolean }) =>
        counted("mkdir", { path, recursive: options?.recursive }, { method: "POST" }, "change"),
      copy: (from: string, to: string, options?: { readonly overwrite?: boolean }) =>
        counted("copy", { from, to, overwrite: options?.overwrite }, { method: "POST" }, "copy"),
      rename: (from: string, to: string) =>
        counted("rename", { from, to }, { method: "POST" }, "change"),
      remove: (path: string, options?: { readonly recursive?: boolean }) =>
        counted("remove", { path, recursive: options?.recursive }, { method: "POST" }, "change"),
    };
  }
  get clock() {
    const app = this.#app();
    const build = (this.ctx as unknown as { readonly props: { readonly build?: string } }).props
      .build;
    const apps = this.env.APPS;
    return {
      setWake: async (at: number | null): Promise<void> => {
        await apps.getByName(app).setWake(at, build);
      },
    };
  }
  async probe(challenge: string): Promise<void> {
    await this.env.APPS.getByName(this.#app()).probed(challenge);
  }
  get telemetry() {
    const app = this.#app();
    const apps = this.env.APPS;
    return {
      export: async (batch: TelemetryBatch): Promise<void> => {
        await apps.getByName(app).ingest(batch);
      },
    };
  }
  get pages() {
    const app = this.#app();
    const apps = this.env.APPS;
    return {
      changed: async (): Promise<void> => {
        await apps.getByName(app).broadcast("change");
      },
    };
  }
}

class NetworkRefused extends Error {
  override readonly name = "NetworkRefused";
}

const SUBREQUEST_BUDGET = subrequestBudgetReason;
const SUBREQUEST_REFUSAL = /Too many subrequests/u;
const SUBREQUEST_LIMIT_REACHED = "SubrequestLimitReached";
const PROBE_METHOD = "executorHostProbe";
const PROBE_MS = 5_000;
const FINAL_SETTLE_MS = 1_500;
const SILENT_PROBES_BACKOFF = 5;
const HOST_MAIN = "executor-host-copy.js";

type EntrypointContext = ConstructorParameters<typeof WorkerEntrypoint<Environment>>[0];

const countSession = (env: Environment, ctx: EntrypointContext) => {
  if (env.APP_COPY_SUBREQUESTS == null) return;
  const app = (ctx as unknown as { readonly props: { readonly app: string } }).props.app;
  ctx.waitUntil(
    env.APPS.getByName(app)
      .charge()
      .catch(() => undefined),
  );
};

type ProbeVerdict = "reached" | "refused" | "inconclusive";

const PLATFORM_FOR_TEST = "executor-host-platform-for-test.js";

const platformForTest = (allowance: number) =>
  [
    `let spent = 0;`,
    `const charge = () => {`,
    `  spent += 1;`,
    `  if (spent > ${allowance}) throw new Error("Too many subrequests by single Worker invocation. (the platform this test stands in for)");`,
    `};`,
    `const sent = globalThis.fetch;`,
    `globalThis.fetch = function fetch(...args) {`,
    `  try { charge(); } catch (error) { return Promise.reject(error); }`,
    `  return sent.apply(this, args);`,
    `};`,
    `const charging = (target, parent) => new Proxy(target, {`,
    `  get(held, key) {`,
    `    const value = Reflect.get(held, key);`,
    `    if (typeof key !== "string" || value === null) return value;`,
    `    if (key === "then") return typeof value === "function" ? value.bind(held) : value;`,
    `    return typeof value === "function" || typeof value === "object" ? charging(value, held) : value;`,
    `  },`,
    `  apply(held, _self, args) {`,
    `    try { charge(); } catch (error) { return Promise.reject(error); }`,
    `    return Reflect.apply(held, parent, args);`,
    `  },`,
    `});`,
    `// Cloudflare counts a facet's requests from its start, even in an isolate an earlier copy used.`,
    `export const onPlatform = (env) => {`,
    `  spent = 0;`,
    `  return { ...env, EXECUTOR: charging(env.EXECUTOR, undefined) };`,
    `};`,
    ``,
  ].join("\n");

const probeBody = (forTest: "forged" | "unanswered" | null) =>
  forTest === "forged"
    ? `{ return; }`
    : forTest === "unanswered"
      ? `{ await new Promise(() => {}); }`
      : `{ await this.env.EXECUTOR.probe(challenge); }`;

const hostMain = (
  main: string,
  platform: number | null,
  probeForTest: "forged" | "unanswered" | null,
) => {
  const from = JSON.stringify(`./${main.replace(/^\.?\//u, "")}`);
  return [
    ...(platform === null ? [] : [`import { onPlatform } from "./${PLATFORM_FOR_TEST}";`]),
    `import { ${APP_CLASS} as Copy } from ${from};`,
    `export * from ${from};`,
    `export { default } from ${from};`,
    `export class ${APP_CLASS} extends Copy {`,
    ...(platform === null ? [] : [`  constructor(ctx, env) { super(ctx, onPlatform(env)); }`]),
    `  async ${PROBE_METHOD}(challenge) ${probeBody(probeForTest)}`,
    `}`,
    ``,
  ].join("\n");
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 20;

const refusal = (url: URL, reason: string) =>
  new NetworkRefused(`Executor refused this request to ${url.host}: ${reason}`);

export class AppOutbound extends WorkerEntrypoint<Environment> {
  // external: workerd constructs the copy's outbound entrypoint for each fetch, plain socket and WebSocket the copy opens, after Cloudflare has charged the copy for it; a TLS socket is charged too but refused before this entrypoint is built (workerd's sockets.c++ and worker-entrypoint.c++), and the Cache API is charged without reaching it, so the host never counts either.
  constructor(ctx: EntrypointContext, env: Environment) {
    super(ctx, env);
    countSession(env, ctx);
  }
  async fetch(request: Request): Promise<Response> {
    const open = this.env.APPS_PRIVATE_FETCH === true;
    const allowed = new Set(this.env.APPS_ALLOWED_ORIGINS ?? []);
    let current = request;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const url = new URL(current.url);
      if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol))
        throw refusal(url, "apps may only reach http, https, ws and wss addresses.");
      const exact = allowed.has(url.origin);
      if (!open && !exact && isPrivateHostname(url.hostname))
        throw refusal(
          url,
          "it is a loopback, link-local or private address, which apps on this Executor may not reach.",
        );
      if (open) return fetch(current);
      const sending = new Request(current, { redirect: "manual" });
      const response: Response = exact
        ? await fetch(sending)
        : ((await this.env.PUBLIC_FETCH.fetch(sending as never)) as unknown as Response);
      const location = response.headers.get("location");
      if (
        current.redirect === "manual" ||
        !REDIRECT_STATUSES.has(response.status) ||
        location === null
      )
        return response;
      if (current.redirect === "error")
        throw new TypeError(`${url.href} redirected, and the request does not follow redirects.`);
      const next = new URL(location, url);
      const asGet =
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && current.method === "POST");
      if (!asGet && current.body !== null) return response;
      const headers = new Headers(current.headers);
      if (next.origin !== url.origin)
        for (const name of ["authorization", "cookie", "proxy-authorization"]) headers.delete(name);
      if (asGet) for (const name of ["content-type", "content-length"]) headers.delete(name);
      current = new Request(next, {
        method: asGet && current.method !== "HEAD" ? "GET" : current.method,
        headers,
        body: null,
        redirect: current.redirect,
        signal: current.signal,
      });
    }
    throw new TypeError(`${request.url} redirected more than ${MAX_REDIRECTS} times.`);
  }
}

const ICON_FETCH_MS = 5_000;
const ICON_REDIRECTS = 3;

const fetchIcon = async (
  env: Environment,
  address: string,
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: string }
> => {
  const signal = AbortSignal.timeout(ICON_FETCH_MS);
  const allowed = new Set(env.APPS_ALLOWED_ORIGINS ?? []);
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return { ok: false, reason: "its address is not a URL" };
  }
  const first = url;
  try {
    for (let hop = 0; hop <= ICON_REDIRECTS; hop++) {
      if (url.protocol !== "https:" && url.protocol !== "http:")
        return { ok: false, reason: "its address is not http or https" };
      if (url.host !== first.host) return { ok: false, reason: "it redirected to another host" };
      const exact = allowed.has(url.origin);
      if (env.APPS_PRIVATE_FETCH !== true && !exact && isPrivateHostname(url.hostname))
        return { ok: false, reason: "its address is a private one" };
      const sending = new Request(url, { redirect: "manual", signal });
      const response: Response =
        exact || env.APPS_PRIVATE_FETCH === true
          ? await fetch(sending)
          : ((await env.PUBLIC_FETCH.fetch(sending as never)) as unknown as Response);
      const location = response.headers.get("location");
      if (REDIRECT_STATUSES.has(response.status) && location !== null) {
        await response.body?.cancel();
        url = new URL(location, url);
        continue;
      }
      if (response.status < 200 || response.status >= 300) {
        await response.body?.cancel();
        return { ok: false, reason: `it answered ${response.status}` };
      }
      const declared = Number(response.headers.get("content-length") ?? "0");
      if (declared > ICON_BYTES) {
        await response.body?.cancel();
        return { ok: false, reason: `it has ${declared} bytes, over the limit of ${ICON_BYTES}` };
      }
      const reader = response.body?.getReader();
      const chunks: Array<Uint8Array> = [];
      let size = 0;
      while (reader !== undefined) {
        const read = await reader.read();
        if (read.done) break;
        size += read.value.byteLength;
        if (size > ICON_BYTES) {
          await reader.cancel();
          return { ok: false, reason: `it has more than ${ICON_BYTES} bytes` };
        }
        chunks.push(read.value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { ok: true, bytes };
    }
    return { ok: false, reason: `it redirected more than ${ICON_REDIRECTS} times` };
  } catch {
    return {
      ok: false,
      reason: signal.aborted
        ? `it did not answer within ${ICON_FETCH_MS} ms`
        : "it could not be reached",
    };
  }
};

const iconOf = async (
  env: Environment,
  src: string,
): Promise<
  | { readonly ok: true; readonly mimeType: string; readonly base64: string }
  | { readonly ok: false; readonly reason: string }
> => {
  const read = src.startsWith("data:") ? dataBytes(src) : await fetchIcon(env, src);
  if (!read.ok) return read;
  const checked = checkIcon(read.bytes);
  if (!checked.ok) return checked;
  let binary = "";
  for (const byte of checked.bytes) binary += String.fromCharCode(byte);
  return { ok: true, mimeType: checked.mimeType, base64: btoa(binary) };
};

type Exports = {
  readonly Capabilities: (options: {
    readonly props: { readonly app: string; readonly build: string };
  }) => Fetcher;
  readonly AppOutbound: (options: { readonly props: { readonly app: string } }) => Fetcher;
  readonly FacetTail: (options: { readonly props: { readonly app: string } }) => Fetcher;
};

const INVOCATION_HEADER = "x-executor-invocation";
const WAKE_TAIL_MS = 2 * 60_000;
const WAKE_MATCH_SLACK_MS = 1_000;

export interface FacetUsage {
  readonly at: number | null;
  readonly invocation: string | null;
  readonly rpc: string | null;
  readonly outcome: string;
  readonly cpuMs: number;
  readonly wallMs: number;
  readonly exception: string | null;
}

interface FacetTailEvent {
  readonly eventTimestamp?: number | null;
  readonly outcome?: string;
  readonly cpuTime?: number;
  readonly wallTime?: number;
  readonly exceptions?: ReadonlyArray<{ readonly name?: string; readonly message?: string }>;
  readonly event?: {
    readonly request?: { readonly headers?: Readonly<Record<string, string>> };
    readonly rpcMethod?: string;
  } | null;
}

export class FacetTail extends WorkerEntrypoint<Environment> {
  async tail(events: ReadonlyArray<FacetTailEvent>): Promise<void> {
    const app = (this.ctx as unknown as { readonly props: { readonly app: string } }).props.app;
    const usage = events.map((event): FacetUsage => {
      const exception = event.exceptions?.[0];
      return {
        at: event.eventTimestamp ?? null,
        invocation: event.event?.request?.headers?.[INVOCATION_HEADER] ?? null,
        rpc: event.event?.rpcMethod ?? null,
        outcome: event.outcome ?? "unknown",
        cpuMs: event.cpuTime ?? 0,
        wallMs: event.wallTime ?? 0,
        exception:
          exception === undefined
            ? null
            : `${exception.name ?? "Error"}: ${exception.message ?? ""}`.slice(0, 500),
      };
    });
    if (usage.length > 0) await this.env.APPS.getByName(app).facetUsage(usage);
  }
}

const DRAIN_MS = 5_000;
const RECHECK_MS = 1_000;
const ARM_RETRY_FIRST_MS = 1_000;
const STATUS_RETRY_CEILING_MS = 300_000;
const STATUS_FAILURES = "status-check-failures";
const STATUS_RETRY_AT = "status-check-retry-at";
const ARM_RETRY_CEILING_MS = 30_000;
const STATUS_MS = 5_000;

const EVENTS_MS = 5_000;
const CLEANUP_MS = 10_000;
const EVENTS_RETRY_MS = 15_000;
const CLEANUP_RETRY_MS = 30_000;
const CLEANUP_RETRY_AT = "database-cleanup-retry-at";
const WAKE_MS = 15_000;
const DESCRIBE_MS = 15_000;
const MIGRATE_MS = 60_000;
const DATABASE_RECHECK_THROTTLE_MS = 10_000;
const DATABASE_FULL_REFUSALS = "database-full-refusals";
const DATABASE_FULL = "database-full";

interface DatabaseFull {
  readonly bytes: number;
  readonly limit: number;
  readonly at: number;
  readonly cleanedAt?: number | undefined;
}

class FirstResponseTimeout extends Error {
  override readonly name = "FirstResponseTimeout";
}
const PRUNE_BUDGET = 200;
const RECORD_FAILURES = "records-write-failures";
const START_FAILURE = "records-start-failure";
const PARKED = "records-parked";

interface RecordWriteFailures {
  readonly count: number;
  readonly lastError: string;
  readonly at: number;
}
const TOOL_RESULT_PEEK_BYTES = 64 * 1024;

interface OpenCall {
  readonly row: Omit<
    Invocation,
    "durationMs" | "outcome" | "statusCode" | "errorTag" | "errorMessage" | "bytesOut"
  >;
  cutOff: boolean;
  stoppedFor?: CopyStopCause | undefined;
  readonly pins: CallPins | null;
}

const stoppedWhy = (call: OpenCall) =>
  call.stoppedFor === "AfterSubrequests"
    ? "its copy had made most of the outbound requests the platform allows one copy"
    : "it was deployed again or removed";

const parseJson = <A>(text: string | null): A | null => {
  if (text === null) return null;
  try {
    return JSON.parse(text) as A;
  } catch {
    return null;
  }
};

const describeCall = (request: Request, version: string): OpenCall["row"] => {
  const identity = parseJson<CallerIdentity>(request.headers.get(IDENTITY_HEADER));
  const call = parseJson<CallContext>(request.headers.get(CALL_HEADER));
  const traceId =
    /^00-([0-9a-f]{32})-/u.exec(request.headers.get("traceparent") ?? "")?.[1] ?? null;
  const kind: InvocationKind = call?.kind ?? "request";
  const name = call?.name ?? `${request.method} ${new URL(request.url).pathname}`;
  return {
    id: call?.invocation ?? crypto.randomUUID(),
    kind,
    name,
    via: call?.via ?? null,
    callerUser: identity?.user.id ?? null,
    callerOrg: identity?.organization.id ?? null,
    reference: call?.reference ?? null,
    approval: call?.approval ?? null,
    traceId,
    version,
    startedAt: Date.now(),
  };
};

const toolOutcome = (status: number, peeked: string): InvocationOutcome => {
  if (status >= 500) return "error";
  if (/"isError"\s*:\s*true/u.test(peeked)) return "tool_error";
  if (/"error"\s*:\s*\{/u.test(peeked) && !/"result"\s*:/u.test(peeked)) return "error";
  return "ok";
};
const MAX_FAILURE_MESSAGE = 2_000;

const rpcReply = (peeked: string): Record<string, unknown> | undefined => {
  const candidates = [
    peeked,
    ...peeked
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim()),
  ];
  for (const candidate of candidates.reverse()) {
    const parsed = parseJson<unknown>(candidate);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  }
  return undefined;
};

const UNCHECKED_FAILURE =
  "Not kept: the answer was too large or too late to check for credentials the app was handed.";

const recordedFailure = (
  sent: AppFailure | null,
  peeked: string,
): { readonly tag: string; readonly message: string } =>
  sent === null
    ? toolFailure(peeked)
    : sent.kind === "redacted"
      ? { tag: sent.tag, message: sent.message }
      : { tag: toolFailure(peeked).tag, message: UNCHECKED_FAILURE };

const toolFailure = (peeked: string): { readonly tag: string; readonly message: string } => {
  const result = rpcReply(peeked)?.result as
    | { readonly content?: ReadonlyArray<unknown>; readonly structuredContent?: unknown }
    | undefined;
  const text = (result?.content ?? [])
    .flatMap((part) => {
      const block = part as { readonly type?: unknown; readonly text?: unknown };
      return block?.type === "text" && typeof block.text === "string" ? [block.text] : [];
    })
    .join("\n");
  const structured =
    typeof result?.structuredContent === "object" && result.structuredContent !== null
      ? (result.structuredContent as Record<string, unknown>)
      : parseJson<Record<string, unknown>>(text);
  const tag =
    typeof structured?._tag === "string"
      ? structured._tag
      : structured !== null && typeof structured === "object"
        ? "Failure"
        : "Error";
  const message = typeof structured?.message === "string" ? structured.message : text;
  return { tag, message: message.slice(0, MAX_FAILURE_MESSAGE) };
};

const READS: ReadonlySet<RecordsRequest["op"]> = new Set([
  "calls",
  "health",
  "runs",
  "run",
  "trace",
  "query",
]);
const DAY = 24 * 60 * 60 * 1000;
const formatBytes = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${Math.round(bytes / 1024 / 1024)} MB` : `${Math.round(bytes / 1024)} KB`;
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const isoDay = (at: number | null) =>
  at === null ? "an unknown day" : new Date(at).toISOString().slice(0, 10);
const APP_WAKE = "app-wake";
const OWNER = "owner";
const RECHECK = "recheck";
// external: Cloudflare and workerd restart an app host object after a few quiet seconds, well inside the idle hold, and the new object holds no copy, so whether the copy was last seen idle is kept in storage.
const IDLE_COPY = "idle-copy";
type IdleCopy = "held" | "gone" | "evicted";
const LAST_ISOLATE = "last-isolate:";
const EVENTS_RETRY = "events-retry";
const EVENTS_FAILURES = "events-handoff-failures";
const EVENTS_RETRY_CEILING_MS = 10 * 60_000;
const EVENTS_DUE = "account-events-due";
const HOOK_MS = accountHookLimits.hookMs;
const RESULT_RESERVE_MS = accountHookLimits.resultReserveMs;
const SHORTEST_HOOK_MS = accountHookLimits.shortestHookMs;
const RELEASE_MS = 5_000;
const RELEASE_RETRY_MS = 250;
const hookDeadline = (ms: number) => `accountEvent() did not answer within ${ms} ms`;
const NOT_A_RESULT = "The app's hook answered with something that is not a result.";
const DELIVERY_SLACK_MS = 5_000;

const within = <A>(ms: number, what: string, promise: Promise<A>): Promise<A> =>
  new Promise<A>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (cause) => {
        clearTimeout(timer);
        reject(cause);
      },
    );
  });

export class AppHost extends DurableObject<Environment> {
  constructor(ctx: DurableObjectState, env: Environment) {
    super(ctx, env);
    requireMachineBindings(env);
    const loadedIn = ctx.storage.kv.get<string>(LOADED_IN);
    if (loadedIn !== undefined && loadedIn !== processId())
      ctx.storage.kv.put(COPY_PROCESS_ENDED, true);
    if (env.ON_CLOUDFLARE !== true) this.#closeCallsOfAnExitedProcess();
  }

  // external: off Cloudflare one workerd process runs at a time, started again only after the last exited, so a mark from another process means that process is gone.
  #closeCallsOfAnExitedProcess() {
    const loadedIn = this.ctx.storage.kv.get<string>(LOADED_IN);
    if (loadedIn !== undefined && loadedIn !== processId()) this.#closeOrphanedCalls(true);
  }

  #loaded: string | undefined;
  #facetBuild: string | undefined;
  #copy = 0;
  #copyLoadedAt = 0;
  #copySubrequests = 0;
  #copyRefused = false;
  #lastSessionAt = 0;
  #calledSinceSession = false;
  #runningHook: { readonly copy: number; cutOff: boolean } | undefined;
  #probedAt = 0;
  #probing: { readonly copy: number; readonly verdict: Promise<ProbeVerdict> } | undefined;
  #challenge: { readonly value: string; readonly arrived: () => void } | undefined;
  #retiring: Promise<void> | undefined;
  #mustGoBy: { readonly copy: number; readonly at: number } | undefined;
  #silentProbes = 0;
  #silenceArmed: number | undefined;
  #silenceTimer: ReturnType<typeof setTimeout> | undefined;
  #wakeSeq = 0;
  #activeCache:
    | { readonly app: string; readonly build: string; readonly description?: AppDescription }
    | undefined;
  #activeKnown = false;
  #activeGeneration = 0;
  #stubs = new Map<string, WorkerStub>();
  #open = 0;
  #lastActive = 0;
  #delivering = false;
  #rings = 0;
  #hooksPaused = 0;
  #removed = false;
  #deliveryDeadline: number | undefined;
  #hookCall: Promise<unknown> | undefined;
  #deliveringEvent: AccountEvent | undefined;
  readonly #checking = new Set<AccountRef>();
  #drained: (() => void) | undefined;
  #hold: Promise<void> | undefined;
  #retireHold: Promise<void> | undefined;
  #deployQueue: Promise<void> = Promise.resolve();
  #generation = 0;
  #store: Records | undefined;
  #unsavedFailures: RecordWriteFailures | undefined;
  #calls = new Set<OpenCall>();
  #hostCalls = new Map<string, string>();
  readonly #stopping = new Map<string, AbortController>();

  #records(): Records {
    this.#store ??= new Records(this.ctx.storage, {
      maxBytes: this.env.RECORDS_BYTES_LIMIT,
      measuresUsage: this.env.MEASURES_USAGE === true,
    });
    return this.#store;
  }

  #keep(write: (records: Records) => void) {
    try {
      write(this.#records());
    } catch (error) {
      this.#countLost(describeError(error));
    }
  }

  #countLost(error: string) {
    const lost =
      this.#unsavedFailures ?? this.ctx.storage.kv.get<RecordWriteFailures>(RECORD_FAILURES);
    const next: RecordWriteFailures = {
      count: (lost?.count ?? 0) + 1,
      lastError: error.slice(0, 1_000),
      at: Date.now(),
    };
    try {
      this.ctx.storage.kv.put(RECORD_FAILURES, next);
      this.#unsavedFailures = undefined;
    } catch {
      this.#unsavedFailures = next;
    }
  }

  #noteStart(failure: StartFailure | null | undefined, build: string) {
    if (failure === undefined) return;
    const last = this.ctx.storage.kv.get<StartFailure | null>(START_FAILURE) ?? null;
    if (failure === null) {
      if (last !== null) this.ctx.storage.kv.put(START_FAILURE, null);
      return;
    }
    if (last?.at === failure.at) return;
    this.ctx.storage.kv.put(START_FAILURE, failure);
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "start",
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: build,
      startedAt: failure.at,
      durationMs: 0,
      outcome: "error",
      statusCode: null,
      errorTag: failure.reason,
      errorMessage:
        failure.settings.length === 0
          ? failure.message
          : `${failure.message} (settings: ${failure.settings.join(", ")})`,
      bytesOut: null,
    });
  }

  async #runMissing(key: string): Promise<Result<never>> {
    const gone = this.#records().removed("run", key);
    if (gone !== undefined)
      return failure(
        "RunCleanedUp",
        gone.reason === "cap"
          ? `Run ${key} ended on ${isoDay(gone.endedAt)} and its record was removed on ${isoDay(gone.removedAt)} to keep this app's records under ${formatBytes(this.#records().capBytes)}, oldest first.`
          : `Run ${key} ended on ${isoDay(gone.endedAt)} and its record was cleaned up on ${isoDay(gone.removedAt)}: Executor keeps an ended run's record ${RETENTION.runsMs / DAY} days.`,
      );
    const ref = parseRunKey(key);
    if (ref?.kind === "scheduled") {
      const slot = Date.parse(ref.slot);
      const before = Date.now() - RETENTION.runsMs;
      const jobs = (await this.#active())?.description?.scheduledJobs;
      if (
        Number.isFinite(slot) &&
        slot < before &&
        Array.isArray(jobs) &&
        jobs.some((job) => job.name === ref.job)
      )
        return failure(
          "RunsCleanedUp",
          `No run ${key} is recorded. Runs of the job ${ref.job} that ended before ${isoDay(before)} have been cleaned up: Executor keeps an ended run's record ${RETENTION.runsMs / DAY} days.`,
        );
    }
    return failure("RunNotFound", `No run ${key} is recorded.`);
  }

  #health(): RecordsHealth {
    const lost =
      this.#unsavedFailures ?? this.ctx.storage.kv.get<RecordWriteFailures>(RECORD_FAILURES);
    return {
      startFailure: this.ctx.storage.kv.get<StartFailure | null>(START_FAILURE) ?? null,
      parked: this.ctx.storage.kv.get<number>(PARKED) ?? 0,
      failedRecordWrites: lost?.count ?? 0,
      lastRecordWriteError: lost?.lastError ?? null,
      lastRecordWriteErrorAt: lost?.at ?? null,
      databaseFull: this.#databaseFull() ?? null,
      unknownMigrations: ((ahead) =>
        ahead === undefined
          ? null
          : {
              build: ahead.build,
              migrations: ahead.applied,
              message: unknownMigrationsMessage(ahead.applied),
              at: ahead.at,
            })(this.#databaseAhead()),
      deploying: this.ctx.storage.kv.get<DeployMarker>(DEPLOYING)?.build ?? null,
      trimmed: this.#records().trims(),
      usage: this.#records().usageToday(),
    };
  }

  #databaseLimit() {
    return this.env.DATABASE_BYTES_LIMIT;
  }

  #databaseFull(): DatabaseFull | undefined {
    const full = this.ctx.storage.kv.get<DatabaseFull>(DATABASE_FULL);
    if (full === undefined) return undefined;
    const limit = this.#databaseLimit();
    if (full.bytes < limit) {
      this.ctx.storage.kv.delete(DATABASE_FULL);
      return undefined;
    }
    if (full.limit !== limit) {
      const changed: DatabaseFull = { bytes: full.bytes, limit, at: full.at };
      this.ctx.storage.kv.put(DATABASE_FULL, changed);
      return changed;
    }
    return full;
  }

  async #cleanUpWhileFull(active: { readonly app: string; readonly build: string }) {
    let admitted: Admitted | undefined;
    let failed = false;
    const hold = this.#hold;
    const generation = this.#generation;
    let copy: number | undefined;
    const superseded = () =>
      this.#hold !== hold ||
      this.#generation !== generation ||
      (copy !== undefined && this.#copy !== copy);
    try {
      if (
        (this.env.CLEANUP_FAILING_FOR_TEST ?? 0) > 0 &&
        (this.ctx.storage.kv.get<number>(DATABASE_FULL_UNTIL) ?? 0) > Date.now()
      )
        throw new Error("The platform's cleanup was refused, for this test.");
      admitted = await this.#admit(active.app, active.build, "look");
      const object = this.#app(active.app, active.build, "look") as unknown as {
        cleanup(): Promise<Settled>;
      };
      copy = this.#copy;
      const held = admitted;
      const settled = await this.#keepLate(
        this.#held(held, active.build, () => object.cleanup()),
        CLEANUP_MS,
        "cleanup()",
        active.build,
        false,
      );
      this.#takeAnswer(settled, active.build);
      await this.#forwardEvents(
        object as unknown as { eventsTaken?(through: number): Promise<void> },
        settled.events,
        active.build,
      );
      if (superseded()) return;
      this.#noteStatus(settled.status, active.build);
      const still = this.ctx.storage.kv.get<DatabaseFull>(DATABASE_FULL);
      if (still !== undefined) {
        const first = still.cleanedAt === undefined;
        const cleaned: DatabaseFull = {
          ...still,
          bytes:
            (this.ctx.storage.kv.get<number>(DATABASE_FULL_UNTIL) ?? 0) > Date.now()
              ? this.#databaseLimit()
              : (settled.status.databaseBytes ?? still.bytes),
          cleanedAt: Date.now(),
        };
        this.ctx.storage.kv.put(DATABASE_FULL, cleaned);
        if (first)
          this.#invocation({
            id: crypto.randomUUID(),
            kind: "internal",
            name: "database-cleanup",
            via: "host",
            callerUser: null,
            callerOrg: null,
            reference: null,
            traceId: null,
            version: active.build,
            startedAt: cleaned.cleanedAt!,
            durationMs: 0,
            outcome: "refused",
            statusCode: null,
            errorTag: "DatabaseFull",
            errorMessage: this.#databaseFullMessage(cleaned),
            bytesOut: null,
          });
      }
    } catch (error) {
      if (superseded()) return;
      failed = true;
      this.#invocation({
        id: crypto.randomUUID(),
        kind: "internal",
        name: "database cleanup failed",
        via: "host",
        callerUser: null,
        callerOrg: null,
        reference: null,
        traceId: null,
        version: active.build,
        startedAt: Date.now(),
        durationMs: 0,
        outcome: "error",
        statusCode: null,
        errorTag: "DatabaseCleanupFailed",
        errorMessage: `The platform's cleanup did not run while the app's database is full, so the app stays stopped; the app host tries again in ${CLEANUP_RETRY_MS / 1000} s. ${describeError(error)}`,
        bytesOut: null,
      });
    } finally {
      if (superseded()) this.ctx.storage.kv.delete(CLEANUP_RETRY_AT);
      else {
        const full = this.#databaseFull() !== undefined;
        if (full && this.#open === 0 && this.#hold === undefined)
          this.#stop("The app's database is full", "AfterDatabaseFull");
        if (failed) this.ctx.storage.kv.put(CLEANUP_RETRY_AT, Date.now() + CLEANUP_RETRY_MS);
        else this.ctx.storage.kv.delete(CLEANUP_RETRY_AT);
        if (!full) this.#recheckSoon();
        else if (failed) this.#recheckSoon(CLEANUP_RETRY_MS);
      }
    }
  }

  async #cleanupNotYet(): Promise<boolean> {
    const retryAt = this.ctx.storage.kv.get<number>(CLEANUP_RETRY_AT);
    if (retryAt === undefined || retryAt <= Date.now()) return false;
    this.ctx.storage.kv.put(RECHECK, retryAt);
    await this.#rearm();
    return true;
  }

  #databaseFullMessage(full: DatabaseFull) {
    if (full.cleanedAt !== undefined)
      return `The app's database holds ${full.bytes} bytes, at or past this host's limit of ${full.limit} bytes, so Executor stopped the app and refuses its requests and wakes. The platform's cleanup last ran at ${new Date(full.cleanedAt).toISOString()} and removed what it may (ended runs and history past their retention): what is left is the app's own data, which only the app can remove, so the app stays stopped. To see what fills it, read the app's database with the records' database query, which is read-only. The ways out: deploy a new version whose migration deletes rows the app no longer needs (a deploy runs its migrations while the app is full), or ask the host's operator to raise the limit.`;
    return `The app's database holds ${full.bytes} bytes, at or past this host's limit of ${full.limit} bytes, so Executor stopped the app and refuses its requests and wakes until it is under the limit. The platform's cleanup removes the app's ended runs and history past their retention now, again after each deploy, and when a manager opens the app's records; the app answers again by itself once that brings it under the limit. To see what fills it, read the app's database with the records' database query, which is read-only. Two other ways out: deploy a new version whose migration deletes rows the app no longer needs (a deploy runs its migrations while the app is full), or ask the host's operator to raise the limit.`;
  }

  #noteDatabase(status: AppStatus, build: string) {
    const limit = this.#databaseLimit();
    const bytes =
      (this.ctx.storage.kv.get<number>(DATABASE_FULL_UNTIL) ?? 0) > Date.now()
        ? limit
        : status.databaseBytes;
    if (bytes === null) return;
    const marked = this.ctx.storage.kv.get<DatabaseFull>(DATABASE_FULL);
    if (bytes < limit) {
      if (marked !== undefined) this.ctx.storage.kv.delete(DATABASE_FULL);
      return;
    }
    if (marked !== undefined) return;
    const full: DatabaseFull = { bytes, limit, at: Date.now() };
    this.ctx.storage.kv.put(DATABASE_FULL, full);
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "database-full",
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: build,
      startedAt: full.at,
      durationMs: 0,
      outcome: "refused",
      statusCode: null,
      errorTag: "DatabaseFull",
      errorMessage: this.#databaseFullMessage(full),
      bytesOut: null,
    });
    if (this.#open === 0 && this.#hold === undefined)
      this.#stop("The app's database is full", "AfterDatabaseFull");
  }

  #lastFullRecheck = 0;

  #awaitingWakes: Array<{
    readonly id: string;
    readonly startedAt: number;
    readonly endedAt: number;
  }> = [];

  #wakeOf(event: FacetUsage): string | null {
    if (event.rpc !== "wake" || event.at === null) return null;
    const at = event.at;
    const fits = this.#awaitingWakes.filter(
      (wake) =>
        wake.startedAt - WAKE_MATCH_SLACK_MS <= at && at <= wake.endedAt + WAKE_MATCH_SLACK_MS,
    );
    if (fits.length !== 1) return null;
    this.#awaitingWakes = this.#awaitingWakes.filter((wake) => wake !== fits[0]);
    return fits[0]!.id;
  }

  #awaitTail(id: string, startedAt: number) {
    if (this.env.MEASURES_USAGE !== true) return;
    this.#awaitingWakes.push({ id, startedAt, endedAt: Date.now() });
    if (this.#awaitingWakes.length > 50) this.#awaitingWakes.shift();
  }

  async facetUsage(usage: ReadonlyArray<FacetUsage>): Promise<void> {
    let unmatched = 0;
    const now = Date.now();
    this.#awaitingWakes = this.#awaitingWakes.filter((wake) => now - wake.endedAt < WAKE_TAIL_MS);
    for (const each of usage) {
      if (each.at !== null && each.at >= this.#copyLoadedAt)
        this.#suspect(
          each.exception,
          "an invocation of the copy ended with the platform's refusal",
          this.#copy,
        );
      if (each.outcome === "unknown" || each.cpuMs > each.wallMs) {
        unmatched += 1;
        continue;
      }
      this.#records().countUsage(each.at ?? now, each.cpuMs, each.wallMs);
      const invocation = each.invocation ?? this.#wakeOf(each);
      if (invocation === null) {
        unmatched += 1;
        continue;
      }
      const kept = this.#records().usage({
        invocation,
        cpuMs: each.cpuMs,
        wallMs: each.wallMs,
        outcome: each.outcome,
        ...(each.outcome === "exceededCpu" ? { message: platformStops.cpu(null).message } : {}),
        ...(each.exception === null ? {} : { exception: each.exception }),
      });
      if (!kept) unmatched += 1;
    }
    if (unmatched > 0)
      console.log(
        `${unmatched} of ${usage.length} facet tail events matched no recorded call, or carried no figures that can be true (an RPC into the app, a call whose row was not written, or an aborted copy's event), so their CPU and wall time were dropped.`,
      );
  }

  #isolates = new Map<string, string>();

  #noteIsolate(status: AppStatus, build: string) {
    const last = this.#isolates.get(build);
    this.#isolates.set(build, status.isolate);
    if (last === undefined) {
      const key = `${LAST_ISOLATE}${build}`;
      const before = this.ctx.storage.kv.get<string>(key);
      if (before === status.isolate) return;
      const started: Invocation | undefined =
        before === undefined
          ? undefined
          : {
              id: crypto.randomUUID(),
              kind: "internal",
              name: "started in a new isolate",
              via: "platform",
              callerUser: null,
              callerOrg: null,
              reference: status.isolate,
              traceId: null,
              version: build,
              startedAt: Date.now(),
              durationMs: 0,
              outcome: "ok",
              statusCode: null,
              errorTag: "NewIsolate",
              errorMessage:
                "The app started in a new isolate: the platform did not keep the one its last copy ran in. Nothing in memory carries over from one copy to the next in any case; durable state is untouched.",
              bytesOut: null,
            };
      try {
        this.ctx.storage.transactionSync(() => {
          this.ctx.storage.kv.put(key, status.isolate);
          if (started !== undefined) this.#records().invocation(started);
        });
      } catch (error) {
        this.#countLost(describeError(error));
      }
      return;
    }
    if (last === status.isolate) return;
    try {
      this.ctx.storage.kv.put(`${LAST_ISOLATE}${build}`, status.isolate);
    } catch (error) {
      this.#countLost(describeError(error));
    }
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "isolate replaced",
      via: "platform",
      callerUser: null,
      callerOrg: null,
      reference: status.isolate,
      traceId: null,
      version: build,
      startedAt: Date.now(),
      durationMs: 0,
      outcome: "ok",
      statusCode: null,
      errorTag: "IsolateReplaced",
      errorMessage:
        "The app answered from a new isolate that Executor did not start: the platform replaced it (on Cloudflare, after it ran out of memory). Anything the old isolate held in memory is gone; durable state is untouched.",
      bytesOut: null,
    });
  }

  #buildGivenForTest(build: string): string {
    const nth = this.env.WRONG_APP_BUILD_FOR_TEST ?? 0;
    if (nth === 0) return build;
    const loaded = this.ctx.storage.kv.get<ReadonlyArray<string>>(BUILDS_GIVEN) ?? [];
    const seen = loaded.includes(build) ? loaded : [...loaded, build];
    if (seen !== loaded) this.ctx.storage.kv.put(BUILDS_GIVEN, seen);
    return seen.indexOf(build) + 1 === nth ? `${build}-not-this-one` : build;
  }

  async #copyBuild(object: AppObject): Promise<string | null | undefined> {
    if (object.build === undefined) return undefined;
    return within(BUILD_ASK_MS, "build()", object.build()).catch((error: unknown) => {
      // external: a copy whose runtime predates build() is a stub without the method, and workerd says so in the error.
      if (/does not implement the method/u.test(describeError(error))) return undefined;
      throw error;
    });
  }

  #noteBuild(status: AppStatus, build: string): boolean {
    if (typeof status.build !== "string" || status.build === build) return false;
    this.#wrongBuild(status.build, build);
    return true;
  }

  #wrongBuild(answered: string, build: string) {
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "wrong build answered",
      via: "platform",
      callerUser: null,
      callerOrg: null,
      reference: answered,
      traceId: null,
      version: build,
      startedAt: Date.now(),
      durationMs: 0,
      outcome: "error",
      statusCode: null,
      errorTag: "WrongBuild",
      errorMessage: wrongBuildMessage(answered, build),
      bytesOut: null,
    });
    this.#stop(wrongBuildMessage(answered, build), "AfterDeploy");
  }

  #noteStatus(status: AppStatus, build: string): boolean {
    if (this.#noteBuild(status, build)) return false;
    this.#failAlarmWritesForTest(status.next);
    this.#fillDatabaseForTest(status.next);
    this.#noteIsolate(status, build);
    this.#noteStart(status.failure, build);
    this.#noteDatabase(status, build);
    const parkedRuns = status.parked.reduce((total, parked) => total + parked.runs, 0);
    if ((this.ctx.storage.kv.get<number>(PARKED) ?? 0) !== parkedRuns)
      this.ctx.storage.kv.put(PARKED, parkedRuns);
    return true;
  }

  #awaitingRecord(build: string): boolean {
    const awaiting = this.ctx.storage.kv.get<{ readonly build: string; readonly until: number }>(
      AWAITING_RECORD,
    );
    if (awaiting === undefined) return false;
    if (Date.now() > awaiting.until) {
      this.ctx.storage.kv.delete(AWAITING_RECORD);
      return false;
    }
    return awaiting.build === build;
  }

  async deploymentRecorded(build: string | undefined): Promise<void> {
    if (this.#gone()) return;
    const awaiting = this.ctx.storage.kv.get<{ readonly build: string }>(AWAITING_RECORD);
    if (awaiting === undefined || awaiting.build !== build) return;
    this.ctx.storage.kv.delete(AWAITING_RECORD);
    if (this.ctx.storage.kv.get(EVENTS_HELD) !== undefined) this.#recheckSoon();
  }

  async #forwardEvents(
    target: { eventsTaken?(through: number): Promise<void> },
    events: ReadonlyArray<EmittedEvent> | undefined,
    build: string,
  ): Promise<void> {
    if (events === undefined || events.length === 0) {
      this.ctx.storage.kv.delete(EVENTS_RETRY);
      return;
    }
    if (this.#awaitingRecord(build)) {
      this.ctx.storage.kv.put(EVENTS_HELD, true);
      this.ctx.storage.kv.delete(EVENTS_RETRY);
      return;
    }
    this.ctx.storage.kv.delete(EVENTS_HELD);
    this.ctx.storage.kv.delete(EVENTS_RETRY);
    const active = await this.#active();
    const app = active?.app;
    if (active === undefined || app === undefined) return;
    const refusedForTest =
      this.#countedForTest("tool", EVENTS_REFUSED, this.env.EVENTS_REFUSED_FOR_TEST ?? 0) ||
      this.#onFirstBuildForTest(active.build);
    let unanswered = "the app host refused this hand-over, for this test";
    const answer = refusedForTest
      ? undefined
      : await within(
          EVENTS_MS,
          "Recording the app's events",
          this.env.CONTROL.fetch(`https://control.internal${CapabilityPaths.appEvents(app)}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ events }),
          }),
        ).then(
          async (response) => {
            if (response.ok)
              return (await response.json()) as Result<{
                readonly refused: ReadonlyArray<{
                  readonly seq: number;
                  readonly reason: string;
                }>;
              }>;
            unanswered = `it answered HTTP ${response.status}`;
            return undefined;
          },
          (error: unknown) => {
            unanswered = `the request failed: ${describeError(error)}`;
            return undefined;
          },
        );
    if (answer === undefined || !answer.ok) {
      this.#eventsNotHandedOver(
        events,
        build,
        `Executor's event store did not take them (${
          answer === undefined ? unanswered : `it refused: ${answer.error.message}`
        })`,
      );
      return;
    }
    const now = Date.now();
    const refused = answer.value.refused.flatMap((entry) => {
      const event = events.find((candidate) => candidate.seq === entry.seq);
      return event === undefined
        ? []
        : [
            {
              time: now,
              level: "Error" as const,
              message: [
                `Executor did not record the event ${event.name} (id ${event.id}): ${entry.reason}`,
              ],
              annotations: { "executor.event": event.name, "executor.event.id": event.id },
              traceId: null,
              spanId: null,
            },
          ];
    });
    if (refused.length > 0) this.#ingest({ spans: [], logs: refused }, null);
    const taken = await target.eventsTaken?.(Math.max(...events.map((event) => event.seq))).then(
      () => true,
      () => false,
    );
    if (taken === false) {
      this.#eventsNotHandedOver(
        events,
        build,
        "the app did not let go of the events it handed over",
      );
      return;
    }
    this.ctx.storage.kv.delete(EVENTS_FAILURES);
    if (events.length >= EVENTS_PER_ANSWER) this.#retryEvents(0);
  }

  #eventsNotHandedOver(events: ReadonlyArray<EmittedEvent>, build: string, why: string) {
    const failures = (this.ctx.storage.kv.get<number>(EVENTS_FAILURES) ?? 0) + 1;
    this.ctx.storage.kv.put(EVENTS_FAILURES, failures);
    const first = (this.env.EVENTS_RETRY_FOR_TEST_MS ?? 0) || EVENTS_RETRY_MS;
    const delay = Math.min(EVENTS_RETRY_CEILING_MS, first * 2 ** (failures - 1));
    const oldest = Math.min(...events.map((event) => event.occurredAt));
    const count =
      events.length >= EVENTS_PER_ANSWER ? `at least ${events.length}` : String(events.length);
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "events not handed over",
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: build,
      startedAt: Date.now(),
      durationMs: 0,
      outcome: "error",
      statusCode: null,
      errorTag: "EventsNotHandedOver",
      errorMessage: `${count} of the app's events, the oldest from ${new Date(oldest).toISOString()}, are still waiting in its outbox: ${why} (${failures} time${failures === 1 ? "" : "s"} in a row). The app host tries again in ${Math.round(delay / 1000)} s; the events stay in the app's database until then.`,
      bytesOut: null,
    });
    this.#retryEvents(delay);
  }

  #retryEvents(after = EVENTS_RETRY_MS) {
    if (this.#removed) return;
    const at = Date.now() + after;
    const queued = this.ctx.storage.kv.get<number>(EVENTS_RETRY);
    if (queued === undefined || at < queued) this.ctx.storage.kv.put(EVENTS_RETRY, at);
    this.#rearmInBackground();
  }

  #takeAnswer(settled: Settled, build: string, copy?: number) {
    this.#ingest(settled.batch, build);
    if (this.env.APP_COPY_SUBREQUESTS != null && copy !== undefined && copy === this.#copy)
      for (const log of settled.batch?.logs ?? [])
        this.#suspect(
          JSON.stringify([log.message, log.annotations]),
          "a log line of the app said the platform refused a request",
          copy,
        );
    const dropped =
      settled.eventsDropped ??
      (this.#countedForTest(
        "tool",
        EVENTS_DROPPED_REPORTED,
        (this.env.EVENTS_DROPPED_FOR_TEST ?? 0) > 0 ? 1 : 0,
      )
        ? {
            count: this.env.EVENTS_DROPPED_FOR_TEST ?? 0,
            oldestAt: Date.now() - EVENT_RETENTION_MS,
          }
        : undefined);
    if (dropped === undefined || dropped.count === 0) return;
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "events dropped",
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: build,
      startedAt: Date.now(),
      durationMs: 0,
      outcome: "error",
      statusCode: null,
      errorTag: "EventsDropped",
      errorMessage: `${dropped.count} of the app's events were dropped from its outbox: Executor had not taken them ${EVENT_RETENTION_MS / DAY} days after they were written, the oldest at ${new Date(dropped.oldestAt).toISOString()}, which is as long as Executor keeps an event.`,
      bytesOut: null,
    });
  }

  #ingest(batch: TelemetryBatch | null, version: string | null) {
    if (batch !== null) this.#keep((records) => records.ingest(batch, { version }));
  }

  #invocation(row: Invocation) {
    this.#keep((records) => records.invocation(row));
  }

  #ingestsRefusedForTest = 0;

  async ingest(batch: TelemetryBatch): Promise<void> {
    if (this.#ingestsRefusedForTest < (this.env.INGEST_FAILING_FOR_TEST ?? 0)) {
      this.#ingestsRefusedForTest += 1;
      throw new Error("The app host refused this telemetry push, for this test.");
    }
    this.#ingest(batch, (await this.#active())?.build ?? null);
  }

  #exports(): Exports {
    return (this.ctx as unknown as { readonly exports: Exports }).exports;
  }

  async #vendor(key: string, build: string): Promise<Readonly<Record<string, string>>> {
    const known = vendorBundles.get(key);
    if (known !== undefined) {
      vendorBundles.delete(key);
      vendorBundles.set(key, known);
      return known.files;
    }
    const response = await this.env.CONTROL.fetch(
      `https://control.internal${HostPaths.vendor(key)}`,
    );
    if (!response.ok)
      throw new Error(`The vendor set of build ${build} could not be read (${response.status})`);
    const text = await response.text();
    const files = JSON.parse(text) as Record<string, string>;
    const bytes = text.length;
    if (bytes > VENDOR_CACHE_BYTES) return files;
    vendorBundles.set(key, { files, bytes });
    let held = 0;
    for (const entry of vendorBundles.values()) held += entry.bytes;
    for (const [oldest, entry] of vendorBundles) {
      if (vendorBundles.size <= VENDOR_CACHE_ENTRIES && held <= VENDOR_CACHE_BYTES) break;
      vendorBundles.delete(oldest);
      held -= entry.bytes;
    }
    return files;
  }

  async #code(app: string, build: string) {
    const started = Date.now();
    const step = (what: string) =>
      console.log(`[apps-host load] ${app} build ${build}: ${what} (${Date.now() - started} ms)`);
    step("reading its code");
    const response = await this.env.CONTROL.fetch(
      `https://control.internal${HostPaths.build(build)}`,
    );
    if (!response.ok) throw new Error(`Build ${build} could not be read (${response.status})`);
    const stored = (await response.json()) as StoredBuild;
    step(`code read: ${Object.keys(stored.modules).length} modules`);
    const shared: Record<string, string> = {};
    if (stored.vendor !== null) {
      step(`reading vendor set ${stored.vendor}`);
      const vendor = await this.#vendor(stored.vendor, build);
      step(`vendor set read: ${Object.keys(vendor).length} files`);
      Object.assign(shared, vendor);
    }
    const env: AppEnv = {
      EXECUTOR: this.#exports().Capabilities({
        props: { app, build },
      }) as unknown as AppEnv["EXECUTOR"],
      EXECUTOR_APP_ID: app,
      EXECUTOR_APP_BUILD: this.#buildGivenForTest(build),
      EXECUTOR_APP_URL: stored.url,
      EXECUTOR_CONTRACT_VERSION: CONTRACT_VERSION,
    };
    return appCode({
      stored: {
        ...stored,
        mainModule: HOST_MAIN,
        modules: {
          ...stored.modules,
          [HOST_MAIN]: {
            js: hostMain(
              stored.mainModule,
              this.env.PLATFORM_SUBREQUESTS_FOR_TEST ?? null,
              this.env.PROBE_COPY_FOR_TEST ?? null,
            ),
          },
          ...(this.env.PLATFORM_SUBREQUESTS_FOR_TEST == null
            ? {}
            : {
                [PLATFORM_FOR_TEST]: {
                  js: platformForTest(this.env.PLATFORM_SUBREQUESTS_FOR_TEST),
                },
              }),
        },
      },
      shared,
      env,
      globalOutbound: this.#exports().AppOutbound({ props: { app } }),
      tail:
        this.env.MEASURES_USAGE === true
          ? this.#exports().FacetTail({ props: { app } })
          : undefined,
      cpuMs: this.env.APP_CPU_MS,
    });
  }

  async #worker(app: string, build: string) {
    const key = `${app}:${build}`;
    if (this.env.LOADER_NAMED) return this.env.LOADER.get(key, () => this.#code(app, build));
    const held = this.#stubs.get(key);
    if (held !== undefined) return held;
    const stub = this.env.LOADER.load(await this.#code(app, build));
    this.#stubs.set(key, stub);
    return stub;
  }

  #keepOnly(build: string) {
    for (const held of this.#stubs.keys())
      if (!held.endsWith(`:${build}`)) this.#stubs.delete(held);
  }

  #appId: string | undefined;
  #lastStartMs: number | null = null;
  #stoppedFor: CopyStopCause | undefined;
  #stoppedBecause: string | undefined;
  #copyReason: CopyReason = "FirstStart";

  #started: string | undefined;
  #admitting: { readonly build: string; readonly done: Promise<Admitted> } | undefined;

  #permit(): Promise<() => Promise<void>> {
    const gate = this.env.STARTS?.getByName(START_GATE);
    if (gate === undefined) return Promise.resolve(() => Promise.resolve());
    return gate.acquire().then((lease) => () => gate.release(lease).catch(() => undefined));
  }

  async #admit(app: string, build: string, purpose: "work" | "look" = "work"): Promise<Admitted> {
    if (this.#started === build) return { fresh: false, startedAt: null, startMs: null };
    const pending = this.#admitting;
    if (pending !== undefined && pending.build === build) {
      await pending.done;
      return { fresh: false, startedAt: null, startMs: null };
    }
    const done = this.#admitOnce(app, build, purpose);
    this.#admitting = { build, done };
    try {
      return await done;
    } finally {
      if (this.#admitting?.done === done) this.#admitting = undefined;
    }
  }

  async #admitOnce(app: string, build: string, purpose: "work" | "look"): Promise<Admitted> {
    const permit = await this.#permit();
    let held = true;
    const release = () => {
      if (!held) return Promise.resolve();
      held = false;
      return permit();
    };
    const replaced = await this.#replacedWhileWaiting(build);
    if (replaced !== undefined) {
      await release();
      throw new StartStopped(replaced);
    }
    const fresh = this.#loaded !== build;
    const startedAt = Date.now();
    try {
      const object = this.#app(app, build, purpose);
      if (fresh) await object.status();
    } catch (error) {
      await release();
      throw error;
    }
    this.#started = build;
    this.ctx.waitUntil(release());
    return fresh
      ? { fresh: true, startedAt, startMs: Date.now() - startedAt }
      : { fresh: false, startedAt: null, startMs: null };
  }

  async #held<A>(admitted: Admitted, build: string, work: () => Promise<A>): Promise<A> {
    if (!admitted.fresh) return work();
    const outcome = await work().then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    this.#recordStart(build, admitted.startedAt ?? Date.now(), admitted.startMs ?? 0, outcome.ok);
    if (outcome.ok) return outcome.value;
    throw outcome.error;
  }

  #recordStart(build: string, started: number, startMs: number, ok: boolean) {
    this.#lastStartMs = startMs;
    this.#invocation({
      start: "cold",
      startMs: this.#lastStartMs,
      id: crypto.randomUUID(),
      kind: "internal",
      name: "starting",
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: build,
      startedAt: started,
      durationMs: startMs,
      outcome: ok ? "ok" : "crashed",
      statusCode: null,
      errorTag: this.#copyReason,
      errorMessage: COPY_REASONS[this.#copyReason],
      bytesOut: null,
    });
  }

  async #replacedWhileWaiting(build: string): Promise<string | undefined> {
    if (this.#removed) return "The app was removed while this call waited to start";
    const deploying = this.ctx.storage.kv.get<DeployMarker>(DEPLOYING)?.build;
    if (deploying !== undefined && deploying !== build)
      return "The app was deployed again while this call waited to start";
    if ((await this.#active())?.build !== build)
      return "The app was deployed again while this call waited to start";
    return undefined;
  }

  #stop(reason: string, cause: CopyStopCause) {
    if (this.#loaded === undefined && this.#facetBuild === undefined) return;
    if (cause === "AfterIdle") this.ctx.storage.kv.put<IdleCopy>(IDLE_COPY, "gone");
    else if (cause === "AfterLoadedAppsLimit")
      this.ctx.storage.kv.put<IdleCopy>(IDLE_COPY, "evicted");
    else this.#notIdle();
    this.#stoppedFor = cause;
    this.#stoppedBecause = reason;
    if (cause === "AfterSubrequests" && this.#runningHook?.copy === this.#copy)
      this.#runningHook.cutOff = true;
    this.#copy += 1;
    for (const call of this.#calls) {
      call.cutOff = true;
      call.stoppedFor ??= cause;
    }
    this.#isolates.clear();
    if (this.#countedForTest("tool", NEW_ISOLATES, this.env.NEW_ISOLATE_AFTER_STOP_FOR_TEST ?? 0))
      this.#stubs.clear();
    this.ctx.facets.abort(FACET, new Error(reason));
    this.#facetBuild = undefined;
    this.#loaded = undefined;
    this.#started = undefined;
    this.ctx.storage.kv.delete(LOADED_IN);
    if (this.#appId !== undefined) loadedApps.delete(this.#appId);
  }

  async forgetEarlierProcess(): Promise<void> {
    if (this.#gone()) return;
    const loadedIn = this.ctx.storage.kv.get<string>(LOADED_IN);
    if (loadedIn !== undefined && loadedIn !== processId()) this.ctx.storage.kv.delete(LOADED_IN);
  }

  async noteRestart(restart: HostRestart): Promise<void> {
    if (this.#gone()) return;
    this.#forgetActive();
    this.#closeOrphanedCalls(true);
    const loadedIn = this.ctx.storage.kv.get<string>(LOADED_IN);
    const wasLoaded = loadedIn !== undefined && loadedIn !== processId();
    if (wasLoaded) this.ctx.storage.kv.delete(LOADED_IN);
    const active = await this.#active();
    if (active === undefined) return;
    const exit = `exit code ${restart.exitCode ?? "none"}, signal ${restart.signal ?? "none"}`;
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "app host restarted",
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: active.build,
      startedAt: restart.at,
      durationMs: 0,
      outcome: wasLoaded ? "crashed" : "ok",
      statusCode: null,
      errorTag: wasLoaded ? "AppHostRestarted" : null,
      errorMessage: wasLoaded
        ? `The app host's process exited while this app was loaded (${exit}) and was restarted. Requests and runs open in the app at that moment were lost; the server's log has the process's last output.`
        : `The app host's process exited (${exit}) and was restarted. This app was not loaded at that moment, so nothing of it was lost; its next wake is kept.`,
      bytesOut: null,
    });
  }

  #residency(app: string, fresh: boolean) {
    this.#appId = app;
    loadedApps.delete(app);
    loadedApps.set(app, Date.now());
    if (fresh) this.#keepLoadedWithinLimit(app);
  }

  #keepLoadedWithinLimit(app: string) {
    const limit = this.env.LOADED_APPS_LIMIT;
    if (limit === undefined || loadedApps.size <= limit) return;
    const oldest = [...loadedApps.keys()].filter((other) => other !== app).slice(0, 3);
    const apps = this.env.APPS;
    this.ctx.waitUntil(
      (async () => {
        for (const other of oldest) if (await apps.getByName(other).letGoIfIdle(limit)) return;
      })().catch(() => undefined),
    );
  }

  async letGoIfIdle(limit: number): Promise<boolean> {
    if (this.#gone()) return false;
    if (this.#loaded === undefined || this.#open > 0 || this.#hold !== undefined) return false;
    const build = this.#loaded;
    const active = await this.#active();
    if (active === undefined || active.build !== build) return false;
    const target = this.#app(active.app, build, "look");
    const settled = await this.#settleKeeping(target, build).catch(() => undefined);
    if (settled === undefined) return false;
    this.#takeAnswer(settled, build);
    await this.#forwardEvents(target, settled.events, build);
    if (settled.status.inFlight || this.#open > 0 || this.#loaded !== build) return false;
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "let go",
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: build,
      startedAt: Date.now(),
      durationMs: 0,
      outcome: "ok",
      statusCode: null,
      errorTag: "LoadedAppsLimit",
      errorMessage: `Let go to keep at most ${limit} apps loaded in this process.`,
      bytesOut: null,
    });
    this.#stop("Too many apps are loaded", "AfterLoadedAppsLimit");
    return true;
  }

  async charge(): Promise<void> {
    const limits = this.env.APP_COPY_SUBREQUESTS;
    if (limits == null || this.#loaded === undefined) return;
    this.#copySubrequests += 1;
    this.#lastSessionAt = Date.now();
    this.#calledSinceSession = false;
    if (this.#challenge === undefined) this.#silentProbes = 0;
    const spent = this.#copySubrequests;
    if (spent >= limits.letGoAt) this.#mustGo(this.#copy);
    else if (spent === limits.letGoQuietAt) this.#recheckSoon();
  }

  async probed(challenge: string): Promise<void> {
    if (this.#challenge?.value === challenge) this.#challenge.arrived();
  }

  #probeRow(
    name: "outbound probe" | "outbound refused",
    outcome: "ok" | "error",
    tag: string | null,
    message: string,
  ) {
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name,
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: this.#loaded ?? null,
      startedAt: Date.now(),
      durationMs: 0,
      outcome,
      statusCode: null,
      errorTag: tag,
      errorMessage: message,
      bytesOut: null,
    });
  }

  #suspect(text: string | null | undefined, why: string, copy: number) {
    if (text != null && SUBREQUEST_REFUSAL.test(text)) this.#probe(why, copy);
  }

  #probe(why: string, copy: number): Promise<ProbeVerdict> {
    const limits = this.env.APP_COPY_SUBREQUESTS;
    if (limits == null || copy !== this.#copy) return Promise.resolve("inconclusive");
    if (this.#copyRefused) return Promise.resolve("refused");
    const running = this.#probing;
    if (running !== undefined)
      return running.copy === copy ? running.verdict : Promise.resolve("inconclusive");
    if (this.#retiring !== undefined || Date.now() - this.#probedAt < limits.probeEveryMs)
      return Promise.resolve("inconclusive");
    const verdict: Promise<ProbeVerdict> = this.#challengeCopy(why, copy)
      .catch((): ProbeVerdict => "inconclusive")
      .finally(() => {
        if (this.#probing?.verdict === verdict) this.#probing = undefined;
      });
    this.#probing = { copy, verdict };
    this.ctx.waitUntil(verdict);
    return verdict;
  }

  // external: only a session the platform grants after the challenge exists can carry it back, so app code cannot fake its arrival; the copy's own answer only tells a refusal from silence.
  async #challengeCopy(why: string, copy: number): Promise<ProbeVerdict> {
    this.#probedAt = Date.now();
    const active = await this.#active();
    if (
      active === undefined ||
      copy !== this.#copy ||
      this.#loaded !== active.build ||
      this.#retiring !== undefined
    )
      return "inconclusive";
    const value = crypto.randomUUID();
    let arrived: () => void = () => {};
    const acknowledged = new Promise<"acknowledged">((resolve) => {
      arrived = () => resolve("acknowledged");
    });
    this.#challenge = { value, arrived };
    const target = this.#facet(active.app, active.build) as unknown as {
      [PROBE_METHOD](challenge: string): Promise<unknown>;
    };
    const answer = await Promise.race([
      acknowledged,
      target[PROBE_METHOD](value).then(
        () => ({ threw: undefined }),
        (error: unknown) => ({ threw: describeError(error) }),
      ),
      new Promise<"silent">((resolve) => setTimeout(() => resolve("silent"), PROBE_MS)),
    ]);
    if (this.#challenge?.value === value) this.#challenge = undefined;
    if (copy !== this.#copy) return "inconclusive";
    const asked = `The app host had its copy send it a new request carrying a challenge, because ${why}`;
    if (answer === "acknowledged") {
      this.#probeRow(
        "outbound probe",
        "ok",
        null,
        `${asked}, and the challenge arrived: the platform still lets the copy send, so the copy stays.`,
      );
      return "reached";
    }
    if (
      answer === "silent" ||
      (answer.threw !== undefined && !SUBREQUEST_REFUSAL.test(answer.threw))
    ) {
      this.#probeRow(
        "outbound probe",
        "error",
        null,
        answer === "silent"
          ? `${asked}, and the probe was inconclusive: the copy did not answer within ${PROBE_MS / 1000} s and the challenge did not arrive. The copy stays; the app host probes again on its next reason.`
          : `${asked}, and the probe was inconclusive: the copy failed the probe with an error that is not the platform's refusal (${answer.threw.slice(0, 300)}), and the challenge did not arrive. The copy stays; the app host probes again on its next reason.`,
      );
      return "inconclusive";
    }
    this.#copyRefused = true;
    this.#mustGo(copy);
    this.#probeRow(
      "outbound refused",
      "error",
      SUBREQUEST_LIMIT_REACHED,
      `${asked}, and the copy ${answer.threw === undefined ? "answered" : "failed with the platform's refusal"} without the challenge arriving, after the app host had counted ${this.#copySubrequests} requests: the platform refuses the copy's requests, as Cloudflare does once a copy has made too many over its life, or the app's own code kept the request from being sent. The app host replaces the copy within ${DRAIN_MS / 1000} s; the new copy has a full allowance.`,
    );
    return "refused";
  }

  // external: a copy that swallows the platform's refusals reports nothing, so its silence is the only sign of them.
  #probeIfSilent(inFlight: boolean, copy: number) {
    const limits = this.env.APP_COPY_SUBREQUESTS;
    const open = this.#callsOpen() > 0;
    if (limits == null || (!inFlight && !open && !this.#calledSinceSession)) return;
    const quietFor = Date.now() - this.#lastSessionAt;
    if (quietFor < this.#silenceMs(limits)) return;
    const verdict = this.#probe(
      `none of its requests had reached the app host for ${Math.round(quietFor / 1000)} s while ${inFlight ? "its stored work was in flight" : open ? "calls were open in it" : "calls ran in it"}`,
      copy,
    );
    if (!inFlight && open)
      void verdict.then((seen) => {
        if (seen === "reached" && copy === this.#copy)
          this.#silentProbes = Math.min(this.#silentProbes + 1, SILENT_PROBES_BACKOFF);
      });
  }

  #silenceMs(limits: CopySubrequestLimits) {
    return limits.probeEveryMs * 2 ** this.#silentProbes;
  }

  #silenceCheckAt(): number | null {
    const limits = this.env.APP_COPY_SUBREQUESTS;
    if (
      limits == null ||
      this.#loaded === undefined ||
      this.#copyRefused ||
      this.#callsOpen() === 0
    )
      return null;
    return Math.max(
      this.#lastSessionAt + this.#silenceMs(limits),
      this.#probedAt + limits.probeEveryMs,
    );
  }

  // external: most calls end long before their copy could count as silent, so the alarm is set for a silence check only once a call has stayed open that long, not on every call.
  #armSilenceCheck() {
    const at = this.#silenceCheckAt();
    if (at === null || this.#silenceTimer !== undefined) return;
    if (this.#silenceArmed !== undefined && this.#silenceArmed <= at) return;
    this.#silenceTimer = setTimeout(
      () => {
        this.#silenceTimer = undefined;
        if (this.#silenceCheckAt() !== null) this.#rearmInBackground();
      },
      Math.max(0, at - Date.now()),
    );
  }

  #mustGo(copy: number) {
    if (copy !== this.#copy || this.#loaded === undefined) return;
    if (this.#mustGoBy?.copy !== copy) {
      this.#mustGoBy = { copy, at: Date.now() + DRAIN_MS };
      this.ctx.waitUntil(
        new Promise<void>((resolve) => setTimeout(resolve, DRAIN_MS)).then(() =>
          this.#letGoAtDeadline(copy),
        ),
      );
    }
    this.#retireInBackground();
  }

  #mustGoAt(copy: number): number | undefined {
    return this.#mustGoBy?.copy === copy ? this.#mustGoBy.at : undefined;
  }

  // external: a deploy, a settings restart or a removal holds the app while it waits on a hook or on open calls for up to their own bounds, longer than a copy past its hard allowance may keep sending, so at the deadline the copy is let go without waiting for the hold; the holder finds the hook and calls cut off and its copy already stopped.
  #letGoAtDeadline(copy: number) {
    const build = this.#loaded;
    if (copy !== this.#copy || build === undefined || this.#gone()) return;
    const open = this.#callsOpen();
    const spent = this.#copySubrequests;
    const refused = this.#copyRefused;
    const ranMs = Date.now() - this.#copyLoadedAt;
    const hookCutOff = this.#deliveringEvent !== undefined;
    this.#stop(
      "The app's copy had made most of the outbound requests the platform allows one copy",
      "AfterSubrequests",
    );
    this.#retired(build, undefined, {
      spent,
      refused,
      ranMs,
      open,
      inFlight: undefined,
      drained: `the ${DRAIN_MS / 1000} s it may keep sending ended`,
      hookCutOff,
      eventsLeft: 0,
      atDeadline: this.#hold !== undefined && this.#hold !== this.#retireHold,
    });
    this.#recheckSoon();
  }

  #pastLetGo(): boolean {
    const limits = this.env.APP_COPY_SUBREQUESTS;
    return limits != null && this.#loaded !== undefined && this.#copySubrequests >= limits.letGoAt;
  }

  #retirable(open: number, inFlight: boolean): boolean {
    const limits = this.env.APP_COPY_SUBREQUESTS;
    if (limits == null || this.#loaded === undefined) return false;
    const spent = this.#copySubrequests;
    if (this.#copyRefused || spent >= limits.letGoAt) return true;
    return open === 0 && this.#hookCall === undefined && !inFlight && spent >= limits.letGoQuietAt;
  }

  #retireInBackground() {
    if (this.#retiring !== undefined || this.#gone()) return;
    this.ctx.waitUntil(this.#retire());
  }

  #retire(): Promise<void> {
    this.#retiring ??= this.#retireOnce()
      .catch((error: unknown) =>
        this.#invocation({
          id: crypto.randomUUID(),
          kind: "internal",
          name: "let go failed",
          via: "host",
          callerUser: null,
          callerOrg: null,
          reference: null,
          traceId: null,
          version: this.#loaded ?? null,
          startedAt: Date.now(),
          durationMs: 0,
          outcome: "crashed",
          statusCode: null,
          errorTag: error instanceof Error ? error.name : "Error",
          errorMessage: `The app host could not let go of a copy that had made ${this.#copySubrequests} outbound requests; it tries again at its next check. ${describeError(error)}`,
          bytesOut: null,
        }),
      )
      .finally(() => {
        this.#retiring = undefined;
      });
    return this.#retiring;
  }

  async #retireOnce() {
    const limits = this.env.APP_COPY_SUBREQUESTS;
    if (limits == null || this.#gone()) return;
    const copy = this.#copy;
    const active = await this.#active();
    if (active === undefined || this.#loaded !== active.build) return;
    const same = () => this.#copy === copy && this.#loaded === active.build;
    let release: () => void = () => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = this.#deployQueue;
    this.#deployQueue = before.then(() => mine);
    await before;
    this.#hold = mine;
    this.#retireHold = mine;
    this.#hooksPaused += 1;
    const drainBy = Date.now() + DRAIN_MS;
    const until = () => Math.min(drainBy, this.#mustGoAt(copy) ?? drainBy);
    const left = () => Math.max(0, until() - Date.now());
    try {
      if (!same() || !this.#retirable(this.#callsOpen(), false)) return;
      const hook = this.#hookCall;
      if (hook !== undefined)
        await Promise.race([
          hook.catch(() => undefined),
          new Promise<void>((resolve) => setTimeout(resolve, left())),
        ]);
      if (!same() || !this.#retirable(this.#callsOpen(), false)) return;
      const drained = await this.#drain(active, until() - FINAL_SETTLE_MS, true);
      if (!same()) return;
      const target = this.#facet(active.app, active.build);
      const settled =
        left() === 0
          ? undefined
          : await within(left(), "settle()", this.#settleKeeping(target, active.build)).catch(
              () => undefined,
            );
      if (settled !== undefined) this.#takeAnswer(settled, active.build, copy);
      if (!same()) return;
      const open = Math.max(this.#callsOpen(), settled?.status.openCalls ?? 0);
      const inFlight = settled === undefined || settled.status.inFlight;
      if (!this.#retirable(open, inFlight)) return;
      const spent = this.#copySubrequests;
      const refused = this.#copyRefused;
      const ranMs = Date.now() - this.#copyLoadedAt;
      const hookCutOff = this.#deliveringEvent !== undefined;
      this.#stop(
        "The app's copy had made most of the outbound requests the platform allows one copy",
        "AfterSubrequests",
      );
      if ((settled?.events?.length ?? 0) > 0) this.#retryEvents(0);
      this.#retired(active.build, settled?.status, {
        spent,
        refused,
        ranMs,
        open,
        inFlight,
        drained,
        hookCutOff,
        eventsLeft: settled?.events?.length ?? 0,
      });
    } finally {
      this.#hooksPaused -= 1;
      if (this.#hold === mine) this.#hold = undefined;
      if (this.#retireHold === mine) this.#retireHold = undefined;
      release();
      this.#recheckSoon();
    }
  }

  #retired(
    build: string,
    status: AppStatus | undefined,
    copy: {
      readonly spent: number;
      readonly refused: boolean;
      readonly ranMs: number;
      readonly open: number;
      readonly inFlight: boolean | undefined;
      readonly drained: string;
      readonly hookCutOff: boolean;
      readonly eventsLeft: number;
      readonly atDeadline?: boolean;
    },
  ) {
    const now = Date.now();
    const startAt =
      status === undefined || status.inFlight || status.openCalls > 0 ? now : status.next;
    this.ctx.storage.kv.put(APP_WAKE, startAt);
    const why = copy.refused
      ? `a challenge the app host had the copy send never arrived, as when the platform refuses a copy that has made too many outbound requests over its life, after the app host had counted ${copy.spent}`
      : `its copy made ${copy.spent} outbound requests (fetches, sockets and calls to the app host) in ${Math.round(copy.ranMs / 1000)} s, and the platform allows one copy at most ${copySubrequests.platformLimit} over its life`;
    const calls =
      copy.open > 0
        ? `${copy.open} call${copy.open === 1 ? " was" : "s were"} still open and cut off after waiting for ${copy.open === 1 ? "it" : "them"} to end (${copy.drained}).`
        : "No call was open in it.";
    const hook = copy.hookCutOff
      ? " A hook was still running and was cut off; it runs again on the new copy."
      : "";
    const held =
      copy.atDeadline === true
        ? ` A deploy, a settings change or a removal held the app, so the app host let the copy go at the end of the ${DRAIN_MS / 1000} s it may keep sending without waiting for it.`
        : "";
    const again =
      "a stored request runs again from its start on the new copy and a workflow from its last finished step, as after a deploy or a restart, so what the work did outside the app before it was stored may be done twice.";
    const work =
      copy.inFlight === undefined
        ? `The app host did not ask the copy whether stored work was in flight in it; if it was, ${again}`
        : copy.inFlight
          ? `Stored work was in flight in it: ${again}`
          : "No stored work was in flight in it.";
    const events =
      copy.eventsLeft > 0
        ? ` ${copy.eventsLeft} of its events were not handed over yet; they stay in the app's outbox for the new copy to hand over.`
        : "";
    const when =
      startAt === null
        ? "A new copy starts on the app's next call."
        : startAt <= now
          ? "A new copy starts now, through a wake counted against the app's wake budget, and resumes the app's stored work."
          : `A new copy starts at ${new Date(startAt).toISOString()}, or on the app's next call, and resumes the app's stored work.`;
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "let go",
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: build,
      startedAt: now,
      durationMs: 0,
      outcome: "ok",
      statusCode: null,
      errorTag: SUBREQUEST_BUDGET,
      errorMessage: `Let go because ${why}, so the copy is replaced before it runs out.${held} ${calls}${hook} ${work}${events} ${when}`,
      bytesOut: null,
    });
  }

  #wakeBudget(now: number): { readonly allowed: boolean; readonly window: WakeWindow } {
    const kept = this.ctx.storage.kv.get<WakeWindow>(WAKE_WINDOW);
    const window =
      kept === undefined || now - kept.start >= HOUR_MS ? { start: now, count: 0, last: 0 } : kept;
    const allowed =
      window.count < this.env.WAKE_LIMIT_PER_HOUR || now - window.last >= this.env.WAKE_SPACING_MS;
    return { allowed, window };
  }

  #countWake() {
    const now = Date.now();
    const { window } = this.#wakeBudget(now);
    this.ctx.storage.kv.put(WAKE_WINDOW, {
      start: window.start,
      count: window.count + 1,
      last: now,
    });
  }

  #cpuStop(error: unknown) {
    return cpuStopOf(describeError(error), this.env.APP_CPU_MS ?? null);
  }

  async rejectDeployForTest(): Promise<boolean> {
    const rejecting = this.env.DEPLOY_REJECTED_FOR_TEST ?? 0;
    if (rejecting === 0) return false;
    const asked = (this.ctx.storage.kv.get<number>(DEPLOYS_REJECTED) ?? 0) + 1;
    this.ctx.storage.kv.put(DEPLOYS_REJECTED, asked);
    return asked === rejecting;
  }

  async loseDeployAnswerForTest(): Promise<boolean> {
    const losing = this.env.DEPLOY_ANSWER_LOST_FOR_TEST ?? 0;
    if (losing === 0) return false;
    const answered = (this.ctx.storage.kv.get<number>(DEPLOY_ANSWERS) ?? 0) + 1;
    this.ctx.storage.kv.put(DEPLOY_ANSWERS, answered);
    return answered === losing;
  }

  async closeCall(invocation: string, stop: PlatformStopReport): Promise<boolean> {
    const begun = this.#admitted(invocation) || this.#records().has(invocation);
    if (begun)
      this.#keep((records) => records.closeCall(invocation, stop.tag, stop.message, Date.now()));
    this.#closeOrphanedCalls();
    return begun;
  }

  #admissionsReady = false;

  #admissions() {
    const sql = this.ctx.storage.sql;
    if (!this.#admissionsReady) {
      sql.exec("CREATE TABLE IF NOT EXISTS admissions (id TEXT PRIMARY KEY, at INTEGER NOT NULL)");
      sql.exec("CREATE INDEX IF NOT EXISTS admissions_at ON admissions (at)");
      this.#admissionsReady = true;
    }
    return sql;
  }

  #admitted(invocation: string): boolean {
    return (
      this.#admissions().exec("SELECT 1 FROM admissions WHERE id = ?", invocation).toArray()
        .length > 0
    );
  }

  #pruneAdmissions() {
    try {
      this.#admissions().exec(
        "DELETE FROM admissions WHERE rowid IN (SELECT rowid FROM admissions WHERE at < ? ORDER BY at LIMIT ?)",
        Date.now() - ADMISSION_KEEP_MS,
        PRUNE_BUDGET,
      );
    } catch (error) {
      this.#countLost(describeError(error));
    }
  }

  #begin(row: Invocation): "begun" | "elsewhere" | { readonly unrecorded: string } {
    try {
      if (
        row.kind === "request" &&
        this.#countedForTest("tool", BEGINS_FAILED, this.env.BEGIN_FAILING_FOR_TEST ?? 0)
      )
        throw new Error("The call's record could not be written, for this test.");
      return this.ctx.storage.transactionSync(() => {
        if (this.#admitted(row.id)) return false;
        if (!this.#records().begin(row)) return false;
        this.#admissions().exec(
          "INSERT INTO admissions (id, at) VALUES (?, ?)",
          row.id,
          Date.now(),
        );
        return true;
      })
        ? "begun"
        : "elsewhere";
    } catch (error) {
      const said = describeError(error);
      this.#countLost(said);
      return { unrecorded: said };
    }
  }

  async #abortCallForTest(
    row: { readonly kind: string; readonly name: string | null },
    at: "before-begin" | "after-begin" | "after-answer",
  ) {
    const setting = this.env.ABORT_CALL_FOR_TEST;
    const listing = row.kind === "internal" && row.name === "tools/list";
    const target =
      setting === "listing-before-begin"
        ? listing && at === "before-begin"
        : setting === "request-before-begin"
          ? row.kind === "request" && at === "before-begin"
          : setting === "request-after-answer"
            ? row.kind === "request" && at === "after-answer"
            : setting === at && row.kind === "tool";
    if (!target) return;
    if (!this.#countedForTest("tool", CALLS_ABORTED, this.env.ABORT_CALL_TIMES_FOR_TEST ?? 1))
      return;
    await this.ctx.storage.sync();
    this.ctx.abort(`The test aborted the app host ${at} of this call`);
  }

  #orphansClosed = false;
  readonly #bornAt = Date.now();

  #closeOrphanedCalls(copyGone = false) {
    if (this.#orphansClosed) return;
    if (!copyGone && this.#loaded === undefined && this.ctx.storage.kv.get(LOADED_IN) !== undefined)
      return;
    this.#orphansClosed = true;
    const stop = platformStops.restarted();
    this.#keep((records) => records.closeRunning(stop.tag, stop.message, Date.now(), this.#bornAt));
  }

  #closeCallsTheQuietCopyEnded() {
    if (this.#orphansClosed) return;
    this.#orphansClosed = true;
    this.#keep((records) =>
      records.closeRunning("OutcomeUnknown", OUTCOME_UNKNOWN, Date.now(), this.#bornAt, "unknown"),
    );
  }

  #spaceFrom(startedAt: number) {
    const window = this.ctx.storage.kv.get<WakeWindow>(WAKE_WINDOW);
    if (window !== undefined) this.ctx.storage.kv.put(WAKE_WINDOW, { ...window, last: startedAt });
  }

  #wakeHeld() {
    const held = this.ctx.storage.kv.get<number | null>(WAKE_HELD) ?? null;
    return held !== null && Date.now() < held;
  }

  async #wakeRefused(build: string): Promise<boolean> {
    const now = Date.now();
    const budget = this.#wakeBudget(now);
    if (budget.allowed) return false;
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "wake",
      name: "wake",
      via: "alarm",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: build,
      startedAt: now,
      durationMs: 0,
      outcome: "refused",
      statusCode: null,
      errorTag: "WakeLimit",
      errorMessage: `Woken ${budget.window.count} times this hour, the limit is ${this.env.WAKE_LIMIT_PER_HOUR}: until the hour is over, wakes are spaced to one every ${this.env.WAKE_SPACING_MS / 1000} s.`,
      bytesOut: null,
    });
    this.ctx.storage.kv.put(WAKE_HELD, budget.window.last + this.env.WAKE_SPACING_MS);
    await this.#rearm();
    return true;
  }

  #app(app: string, build: string, purpose: "work" | "look" = "work"): AppObject {
    if (this.#loaded !== build) this.#stop("The app was deployed again", "AfterDeploy");
    const fresh = this.#loaded !== build;
    this.#loaded = build;
    if (fresh) {
      const loadedIn = this.ctx.storage.kv.get<string>(LOADED_IN);
      const idle = this.ctx.storage.kv.get<IdleCopy>(IDLE_COPY);
      this.#copyReason =
        this.#stoppedFor ??
        (idle === "gone"
          ? "AfterIdle"
          : idle === "evicted"
            ? "AfterLoadedAppsLimit"
            : this.ctx.storage.kv.get<boolean>(COPY_PROCESS_ENDED) === true
              ? "AfterRestart"
              : loadedIn === processId()
                ? "ReasonUnknown"
                : "FirstStart");
      this.#stoppedFor = undefined;
      this.#copy += 1;
      this.#copyLoadedAt = Date.now();
      this.#lastSessionAt = this.#copyLoadedAt;
      this.#calledSinceSession = false;
      this.#copySubrequests = 0;
      this.#copyRefused = false;
      this.#silentProbes = 0;
      this.ctx.storage.kv.delete(COPY_PROCESS_ENDED);
      this.ctx.storage.kv.put(LOADED_IN, processId());
      this.#armSilenceCheck();
    }
    if (fresh || purpose === "work") this.#used();
    this.#residency(app, fresh);
    return this.#facet(app, build);
  }

  #facet(app: string, build: string): AppObject {
    if (this.#facetBuild !== undefined && this.#facetBuild !== build) {
      this.ctx.facets.abort(
        FACET,
        new Error(`The app's copy runs build ${this.#facetBuild}, and build ${build} is wanted`),
      );
      this.#isolates.clear();
    }
    this.#facetBuild = build;
    const facet = this.ctx.facets.get(FACET, async () => ({
      class: (await this.#worker(app, build)).getDurableObjectClass(APP_CLASS),
    }));
    return facet as unknown as AppObject;
  }

  #keepLate(
    answer: Promise<Settled>,
    ms: number,
    what: string,
    build: string,
    lateForTest: boolean,
  ): Promise<Settled> {
    const waited = lateForTest
      ? Promise.reject(new Error(`${what} answered after the host stopped waiting, for this test.`))
      : within(ms, what, answer);
    return waited.catch((error: unknown) => {
      answer.then(
        (late) => this.#takeAnswer(late, build),
        () => undefined,
      );
      throw error;
    });
  }

  #settleKeeping(target: { settle(): Promise<Settled> }, build: string): Promise<Settled> {
    return this.#keepLate(
      target.settle(),
      STATUS_MS,
      "settle()",
      build,
      (this.env.SETTLE_LATE_FOR_TEST ?? 0) > 0,
    );
  }

  async #takeBeforeRead() {
    const build = this.#loaded;
    if (build === undefined || this.#suspended() || this.env.READS_LEAVE_COPY_FOR_TEST === true)
      return;
    const active = await this.#active();
    if (active === undefined || active.build !== build) return;
    const target = this.#facet(active.app, build);
    const settled = await this.#settleKeeping(target, build).catch(() => undefined);
    if (settled === undefined) return;
    this.#takeAnswer(settled, build);
    await this.#forwardEvents(target, settled.events, build);
  }

  async #active(): Promise<
    | { readonly app: string; readonly build: string; readonly description?: AppDescription }
    | undefined
  > {
    if (this.#activeKnown) return this.#activeCache;
    const generation = this.#activeGeneration;
    const active = await this.ctx.storage.get<{
      app: string;
      build: string;
      description?: AppDescription;
    }>(ACTIVE);
    // external: a deploy can write a new active version while this read is in flight.
    if (generation === this.#activeGeneration) {
      this.#activeCache = active;
      this.#activeKnown = true;
    }
    return active;
  }

  #forgetActive() {
    this.#activeCache = undefined;
    this.#activeKnown = false;
    this.#activeGeneration += 1;
  }

  // external: Durable Object storage reads see a put before it is awaited, so the cache takes
  // the new value first and nothing reads the old version while the write is pending.
  async #setActive(
    active:
      | { readonly app: string; readonly build: string; readonly description?: AppDescription }
      | undefined,
  ) {
    this.#activeCache = active;
    this.#activeKnown = true;
    this.#activeGeneration += 1;
    try {
      if (active === undefined) await this.ctx.storage.delete(ACTIVE);
      else await this.ctx.storage.put(ACTIVE, active);
    } catch (error) {
      this.#forgetActive();
      throw error;
    }
  }

  #closeUnanswered() {
    const ceiling = this.env.FIRST_RESPONSE_CEILING_MS;
    this.#keep((records) => records.closeUnanswered(Date.now(), ceiling + UNANSWERED_GRACE_MS));
    this.#keep((records) =>
      records.closeExpiredApprovals(Date.now(), APPROVAL_LIFETIME_MS + UNANSWERED_GRACE_MS),
    );
  }

  #firstResponseLimit(description: AppDescription | undefined) {
    const hostDefault = this.env.FIRST_RESPONSE_MS;
    const ceiling = this.env.FIRST_RESPONSE_CEILING_MS;
    const declared = description?.http?.firstResponseMs ?? null;
    return declared === null
      ? { ms: hostDefault, declared: false, ceiling }
      : { ms: Math.min(declared, ceiling), declared: true, ceiling };
  }

  #named: NamedOrganizations | undefined;

  #namedOrganizations(): NamedOrganizations {
    this.#named ??= Effect.runSync(
      parseNamedOrganizations(this.env.EXECUTOR_APPS_PLATFORM_ORGANIZATIONS ?? ""),
    );
    return this.#named;
  }

  #suspended(): boolean {
    const named = this.#namedOrganizations();
    if (named.kind === "everyone") return false;
    const owner = this.ctx.storage.kv.get<string>(OWNER);
    return owner === undefined || !isNamedOwner(named, owner);
  }

  async #arm(requested: number | null) {
    const at =
      this.#suspended() && !this.#removed ? Date.now() + suspendedHostRecheck.ms : requested;
    this.#silenceArmed = this.#silenceCheckAt() === null || at === null ? undefined : at;
    const set = await Effect.runPromise(
      Effect.tryPromise(() =>
        (this.ctx.storage.kv.get<number>(ALARM_WRITES_FAIL_UNTIL) ?? 0) > Date.now()
          ? Promise.reject(new Error("The alarm write was refused for this test."))
          : at === null
            ? this.ctx.storage.deleteAlarm()
            : this.ctx.storage.setAlarm(Math.max(at, Date.now() + 5)),
      ).pipe(
        Effect.retry({ schedule: Schedule.exponential("100 millis"), times: 3 }),
        Effect.result,
      ),
    );
    if (set._tag === "Failure") {
      this.#wakeTrouble("wake not set", at, set.failure);
      this.#armAgainSoon();
    } else {
      this.#armRetries = 0;
    }
    await this.#book(at);
    return set._tag === "Success";
  }

  async #book(at: number | null) {
    const app = this.#appId ?? (await this.#active())?.app;
    if (app === undefined || this.env.WAKES === undefined) return;
    const book = this.env.WAKES.getByName(WAKE_BOOK);
    const booked = await Effect.runPromise(
      Effect.tryPromise(() => book.book(app, at)).pipe(
        Effect.retry({ schedule: Schedule.exponential("100 millis"), times: 3 }),
        Effect.result,
      ),
    );
    if (booked._tag === "Failure") this.#wakeTrouble("wake not booked", at, booked.failure);
  }

  #armRetries = 0;
  #armRetry: ReturnType<typeof setTimeout> | undefined;

  #armAgainSoon() {
    if (this.#armRetry !== undefined || this.#removed) return;
    const delay = Math.min(ARM_RETRY_CEILING_MS, ARM_RETRY_FIRST_MS * 2 ** this.#armRetries);
    this.#armRetries += 1;
    this.#armRetry = setTimeout(() => {
      this.#armRetry = undefined;
      this.#rearmInBackground();
    }, delay);
  }

  #wakeTrouble(name: string, at: number | null, error: unknown) {
    const message =
      name === "wake not booked"
        ? `The host could not write this app's next wake${at === null ? "" : ` (${new Date(at).toISOString()})`} into its wake book, so after a restart of the app host it may wake late. The app's own alarm is still set. ${describeError(error)}`
        : `The host could not set this app's alarm${at === null ? "" : ` for ${new Date(at).toISOString()}`}, so it will not wake by itself until something reaches it. ${describeError(error)}`;
    console.error(`${name}: ${message}`);
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name,
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: this.#loaded ?? null,
      startedAt: Date.now(),
      durationMs: 0,
      outcome: "error",
      statusCode: null,
      errorTag: error instanceof Error ? error.name : "Error",
      errorMessage: message,
      bytesOut: null,
    });
  }

  #rearmInBackground() {
    this.#rearm().catch((error: unknown) => this.#wakeTrouble("wake not set", null, error));
  }

  #armForWakeOrEventsOnly() {
    const due = this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null;
    const held = this.ctx.storage.kv.get<number | null>(WAKE_HELD) ?? null;
    const wake = due !== null && held !== null && due < held ? held : due;
    const events =
      this.#delivering || this.#hooksPaused > 0
        ? null
        : (this.ctx.storage.kv.get<number | null>(EVENTS_DUE) ?? null);
    const times = [wake, events, this.#silenceCheckAt()].filter((at): at is number => at !== null);
    return times.length === 0
      ? Promise.resolve(true)
      : this.#arm(this.#notBeforeRetry(Math.min(...times)));
  }

  #rearm(): Promise<boolean> {
    if (this.#removed) return Promise.resolve(true);
    const due = this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null;
    const held = this.ctx.storage.kv.get<number | null>(WAKE_HELD) ?? null;
    const wake = due !== null && held !== null && due < held ? held : due;
    const recheck = this.ctx.storage.kv.get<number | null>(RECHECK) ?? null;
    const events =
      this.#delivering || this.#hooksPaused > 0
        ? null
        : (this.ctx.storage.kv.get<number | null>(EVENTS_DUE) ?? null);
    const outbox = this.ctx.storage.kv.get<number | null>(EVENTS_RETRY) ?? null;
    const heldUntil =
      this.ctx.storage.kv.get(EVENTS_HELD) === undefined
        ? null
        : (this.ctx.storage.kv.get<{ readonly until: number }>(AWAITING_RECORD)?.until ?? null);
    const full = this.#databaseFull() !== undefined;
    const times = (
      full
        ? [recheck, this.#deliveryDeadline ?? null, this.#silenceCheckAt()]
        : [
            wake,
            recheck,
            events,
            outbox,
            heldUntil,
            this.#deliveryDeadline ?? null,
            this.#silenceCheckAt(),
          ]
    ).filter((at): at is number => at !== null);
    return this.#arm(times.length === 0 ? null : this.#notBeforeRetry(Math.min(...times)));
  }

  #notBeforeRetry(at: number) {
    const retryAt = this.ctx.storage.kv.get<number>(STATUS_RETRY_AT);
    return retryAt === undefined || retryAt <= Date.now() ? at : Math.max(at, retryAt);
  }

  #fillDatabaseForTest(at: number | null) {
    const window = this.env.DATABASE_FULL_FOR_TEST_MS ?? 0;
    if (
      window === 0 ||
      at === null ||
      at - Date.now() < ALARM_WRITES_FAIL_FOR_WAKES_AHEAD_MS ||
      this.ctx.storage.kv.get<number>(DATABASE_FULL_UNTIL) !== undefined
    )
      return;
    this.ctx.storage.kv.put(DATABASE_FULL_UNTIL, Date.now() + window);
  }

  #failAlarmWritesForTest(at: number | null) {
    const window = this.env.ALARM_WRITES_FAILING_FOR_TEST_MS ?? 0;
    if (
      window === 0 ||
      at === null ||
      at - Date.now() < ALARM_WRITES_FAIL_FOR_WAKES_AHEAD_MS ||
      this.ctx.storage.kv.get<number>(ALARM_WRITES_FAIL_UNTIL) !== undefined
    )
      return;
    this.ctx.storage.kv.put(ALARM_WRITES_FAIL_UNTIL, Date.now() + window);
  }

  #startDelivery(app: string, build: string, object: AppObject, copy: number) {
    if (this.#delivering || !this.#mayDeliver(copy)) return;
    const due = this.ctx.storage.kv.get<number | null>(EVENTS_DUE) ?? null;
    if (due === null || due > Date.now()) return;
    this.#delivering = true;
    const rings = this.#rings;
    this.#opened();
    this.#deliveryDeadline = Date.now() + HOOK_MS + DELIVERY_SLACK_MS;
    this.#rearmInBackground();
    this.#deliverAccountEvents(app, build, object, copy)
      .then(() => {
        if (this.#rings !== rings && !this.#removed)
          this.ctx.storage.kv.put(EVENTS_DUE, Date.now());
      })
      .catch(() => {
        if (!this.#removed) this.ctx.storage.kv.put(EVENTS_DUE, Date.now() + RECHECK_MS);
      })
      .finally(() => {
        this.#delivering = false;
        this.#deliveryDeadline = undefined;
        this.#closed();
      });
  }

  async #pauseHooks(): Promise<() => void> {
    this.#hooksPaused += 1;
    await this.#hookCall?.catch(() => undefined);
    return () => {
      this.#hooksPaused -= 1;
      this.#recheckSoon();
    };
  }

  #mayDeliver(copy: number) {
    return (
      this.#hooksPaused === 0 &&
      !this.#removed &&
      this.#copy === copy &&
      this.#loaded !== undefined &&
      this.#retiring === undefined &&
      !this.#copyRefused &&
      !this.#pastLetGo()
    );
  }

  async #release(app: string, id: string, claim: string) {
    const until = Date.now() + RELEASE_MS;
    let last = "";
    for (;;) {
      const answer = await within(
        Math.max(1, until - Date.now()),
        "The event store's release",
        controlCall<{
          readonly released?: unknown;
          readonly error?: { readonly message?: unknown };
        }>(this.env, CapabilityPaths.events(app, "release"), { id, claim }),
      ).catch((error: unknown) => ({
        released: undefined,
        error: { message: describeError(error) },
      }));
      if (typeof answer.released === "boolean") return;
      last = String(answer.error?.message ?? JSON.stringify(answer));
      if (Date.now() + RELEASE_RETRY_MS >= until) break;
      await new Promise<void>((resolve) => setTimeout(resolve, RELEASE_RETRY_MS));
    }
    console.log(
      `[apps-host events] ${app}: the claim on ${id} was not released within ${RELEASE_MS} ms (${last.slice(0, 200)}); it is left for the event store's own bound.`,
    );
  }

  async #deliverOne(
    app: string,
    build: string,
    object: AppObject,
    copy: number,
    event: AccountEvent,
  ): Promise<{ readonly next: number | null | undefined } | "released"> {
    const sentAt = Date.now();
    const started = await controlCall<{
      readonly deliver?: unknown;
      readonly claim?: unknown;
      readonly remainingMs?: unknown;
    }>(this.env, CapabilityPaths.events(app, "start"), { id: event.id });
    if (started.deliver !== true) return { next: undefined };
    const claim = typeof started.claim === "string" ? started.claim : undefined;
    const hookMs =
      claim !== undefined && typeof started.remainingMs === "number"
        ? Math.min(HOOK_MS, sentAt + started.remainingMs - RESULT_RESERVE_MS - Date.now())
        : HOOK_MS;
    if (!this.#mayDeliver(copy) || (claim !== undefined && hookMs < SHORTEST_HOOK_MS)) {
      if (claim !== undefined) await this.#release(app, event.id, claim);
      return "released";
    }
    const deadline = hookDeadline(hookMs);
    const hostWritten = (message: string) => message === deadline || message === NOT_A_RESULT;
    const claimBy =
      claim !== undefined && typeof started.remainingMs === "number"
        ? sentAt + started.remainingMs - RESULT_RESERVE_MS
        : Date.now() + HOOK_MS;
    const startedAt = Date.now();
    const hex = (bytes: number) =>
      [...crypto.getRandomValues(new Uint8Array(bytes))]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
    const trace = { traceId: hex(16), spanId: hex(8) };
    let crashed: unknown;
    const id = crypto.randomUUID();
    this.#deliveringEvent = event;
    this.#hostCalls.set(id, `hook:${event.kind}:${event.account.name}`);
    const running = { copy, cutOff: false };
    this.#runningHook = running;
    const answered = await within(
      hookMs,
      "accountEvent()",
      object.accountEvent({ ...event, trace, invocation: id }),
    )
      .then(hookResult, (error: unknown) => {
        crashed = error;
        return describeError(error) === deadline
          ? failure("HookFailed", deadline)
          : failure(hookTag(error instanceof Error ? error.name : undefined), "");
      })
      .finally(() => {
        this.#hostCalls.delete(id);
        if (this.#deliveringEvent === event) this.#deliveringEvent = undefined;
        if (this.#runningHook === running) this.#runningHook = undefined;
      });
    const cutOff = !answered.ok && running.cutOff;
    // external: a copy the platform refuses fails an unlink hook's own requests, and only the copy's next request tells that from the hook's own failure; an unlink is not otherwise delivered again, so it runs again only on a confirmed refusal, never on a probe that could not tell.
    const asks =
      !answered.ok &&
      !cutOff &&
      answered.error.message !== deadline &&
      this.env.APP_COPY_SUBREQUESTS != null;
    const probing = asks ? this.#probe(`the ${event.kind} hook failed`, copy) : undefined;
    const verdict: ProbeVerdict | undefined =
      probing === undefined || event.kind !== "unlinking"
        ? undefined
        : Date.now() + PROBE_MS > claimBy
          ? this.#copyRefused && this.#copy === copy
            ? "refused"
            : "inconclusive"
          : await probing;
    const retried = verdict === "refused";
    const result: AccountEventResult = cutOff
      ? failure(
          SUBREQUEST_BUDGET,
          `The hook was cut off: its copy of the app had made most of the outbound requests the platform allows one copy, and the app host replaced the copy while the hook ran. Executor runs the hook again on the new copy; its call is ${id}.`,
        )
      : retried
        ? failure(
            SUBREQUEST_BUDGET,
            `The hook failed in a copy of the app the platform refuses: a challenge the app host had the copy send never reached it, as when the platform refuses a copy that has made too many outbound requests over its life. Executor runs the hook again on a new copy, a bounded number of times; its call is ${id}.`,
          )
        : answered.ok || hostWritten(answered.error.message)
          ? answered
          : {
              ...answered,
              error: {
                reason: "HookFailed",
                message: `The hook failed with ${answered.error.reason}; its call is ${id}.${verdict === "inconclusive" ? " The app host could not confirm whether the platform had refused its copy's requests, so the hook is not run again." : ""}`,
              },
            };
    const tag = answered.ok
      ? null
      : cutOff || retried
        ? SUBREQUEST_BUDGET
        : hostWritten(answered.error.message)
          ? crashed instanceof Error
            ? crashed.name
            : answered.error.reason
          : answered.error.reason;
    this.#invocation({
      id,
      kind: "hook",
      name: `${event.kind}:${event.account.name}`,
      via: event.cause,
      callerUser: null,
      callerOrg: null,
      reference: event.id,
      traceId: trace.traceId,
      version: build,
      startedAt,
      durationMs: Date.now() - startedAt,
      outcome: result.ok ? "ok" : crashed === undefined ? "error" : "crashed",
      statusCode: null,
      errorTag: tag,
      errorMessage: result.ok ? null : result.error.message,
      bytesOut: null,
    });
    const recorded = await controlCall<{ next: number | null }>(
      this.env,
      CapabilityPaths.events(app, "result"),
      claim === undefined ? { id: event.id, result } : { id: event.id, claim, result },
    );
    return { next: recorded.next };
  }

  async #deliverAccountEvents(app: string, build: string, object: AppObject, copy: number) {
    const pending = await controlCall<{ events: ReadonlyArray<AccountEvent>; next: number | null }>(
      this.env,
      CapabilityPaths.events(app, "due"),
      {},
    );
    let next = pending.next;
    for (const event of pending.events) {
      if (this.#hooksPaused > 0 || !this.#mayDeliver(copy)) {
        next = Date.now();
        break;
      }
      const call = this.#deliverOne(app, build, object, copy, event);
      this.#hookCall = call;
      const answered = await call.finally(() => {
        this.#hookCall = undefined;
      });
      if (answered === "released") {
        next = Date.now();
        break;
      }
      if (answered.next !== undefined) next = answered.next;
    }
    if (!this.#removed) this.ctx.storage.kv.put(EVENTS_DUE, next);
  }

  #callsOpen() {
    return this.#open - (this.#delivering ? 1 : 0);
  }

  #loseAnswerForTest(kind: string) {
    return this.#countedForTest(kind, ANSWERS_LOST, this.env.ANSWERS_LOST_FOR_TEST ?? 0);
  }

  #onFirstBuildForTest(build: string) {
    if ((this.env.EVENTS_REFUSED_ON_FIRST_BUILD_FOR_TEST ?? 0) === 0) return false;
    const first = this.ctx.storage.kv.get<string>(FIRST_BUILD_FOR_TEST);
    if (first === undefined) this.ctx.storage.kv.put(FIRST_BUILD_FOR_TEST, build);
    return (first ?? build) === build;
  }

  #countedForTest(kind: string, key: string, limit: number) {
    if (limit === 0 || kind !== "tool") return false;
    const counted = this.ctx.storage.kv.get<number>(key) ?? 0;
    if (counted >= limit) return false;
    this.ctx.storage.kv.put(key, counted + 1);
    return true;
  }

  #wakeOrEventsDue() {
    const now = Date.now();
    const wakeAt = this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null;
    const eventsAt = this.ctx.storage.kv.get<number | null>(EVENTS_DUE) ?? null;
    return (
      (wakeAt !== null && wakeAt <= now + 5) ||
      (eventsAt !== null && eventsAt <= now && !this.#delivering)
    );
  }

  #recheckSoon(after = 0) {
    if (this.#removed) return;
    this.ctx.storage.kv.put(RECHECK, Date.now() + after);
    this.#rearmInBackground();
  }

  #used() {
    this.#lastActive = Date.now();
    if (this.#loaded !== undefined) this.#notIdle();
  }

  #notIdle() {
    if (this.ctx.storage.kv.get(IDLE_COPY) !== undefined) this.ctx.storage.kv.delete(IDLE_COPY);
  }

  #idleCopyGone(app: string, build: string) {
    this.ctx.storage.kv.put<IdleCopy>(IDLE_COPY, "gone");
    this.ctx.storage.kv.delete(LOADED_IN);
    loadedApps.delete(app);
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "let go",
      via: "host",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: build,
      startedAt: Date.now(),
      durationMs: 0,
      outcome: "ok",
      statusCode: null,
      errorTag: "Idle",
      errorMessage:
        "Gone while idle: the platform restarted this app host object, and the idle copy it held went with it. It starts again on its next call or at its next wake.",
      bytesOut: null,
    });
  }

  #opened() {
    this.#open += 1;
    this.#used();
    this.#calledSinceSession = true;
    this.#armSilenceCheck();
  }

  #closed() {
    this.#open -= 1;
    this.#used();
    if (this.#open > 0) return;
    this.#silentProbes = 0;
    this.#drained?.();
    this.#recheckSoon();
  }

  async #drain(
    copy?: { readonly app: string; readonly build: string },
    until = Date.now() + DRAIN_MS,
    retiring = false,
  ) {
    const began = Date.now();
    const current = this.#copy;
    const ownOpen = this.#open;
    if (this.#open > 0)
      await Promise.race([
        new Promise<void>((resolve) => {
          this.#drained = resolve;
        }),
        new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, until - began))),
      ]);
    this.#drained = undefined;
    const waitedOwn = Date.now() - began;
    const settles: Array<string> = [];
    const said = () =>
      `own calls ${ownOpen} (${waitedOwn} ms)${settles.length === 0 ? "" : `, settles ${settles.join(" ")}`}`;
    if (copy === undefined || this.ctx.storage.kv.get(LOADED_IN) === undefined) return said();
    while (Date.now() < until && this.#copy === current) {
      const asked = Date.now();
      const target = this.#facet(copy.app, copy.build);
      const settling = this.#settleKeeping(target, copy.build).catch(() => undefined);
      const settled = retiring
        ? await Promise.race([
            settling,
            new Promise<undefined>((resolve) =>
              setTimeout(() => resolve(undefined), Math.max(0, until - asked)),
            ),
          ])
        : await settling;
      settles.push(
        settled === undefined
          ? `[failed ${Date.now() - asked} ms]`
          : `[${Date.now() - asked} ms open ${settled.status.openCalls}]`,
      );
      if (settled === undefined) return said();
      this.#takeAnswer(settled, copy.build, current);
      if (!retiring) await this.#forwardEvents(target, settled.events, copy.build);
      if (settled.status.openCalls === 0) return said();
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
    }
    return said();
  }

  #described = new Map<string, AppDescription>();

  async #describeBuild(app: string, build: string): Promise<AppDescription> {
    const known = this.#described.get(build);
    if (known !== undefined) return known;
    const entrypoint = (await this.#worker(app, build)).getEntrypoint() as unknown as AppEntrypoint;
    console.log(`[apps-host load] ${app} build ${build}: loaded; calling describe()`);
    const description = await within(DESCRIBE_MS, "describe()", entrypoint.describe());
    console.log(`[apps-host load] ${app} build ${build}: describe() answered`);
    this.#described.clear();
    this.#described.set(build, description);
    return description;
  }

  async describe(app: string, build: string): Promise<Result<AppDescription>> {
    if (this.#gone())
      return failure(
        "AppRemoved",
        "This app is being removed, so it is not deployed or run again.",
      );
    try {
      return { ok: true, value: await this.#describeBuild(app, build) };
    } catch (error) {
      return failure("DescribeFailed", describeError(error));
    }
  }

  async deploy(app: string, build: string, owner: string): Promise<Result<PreparedBuild>> {
    if (this.#gone())
      return failure(
        "AppRemoved",
        "This app is being removed, so it is not deployed or run again.",
      );
    if (!isNamedOwner(this.#namedOrganizations(), owner))
      return failure("OrganizationNotNamed", platformStops.organizationNotNamed().message);
    this.ctx.storage.kv.put(OWNER, owner);
    const steps = this.#deploySteps(build);
    let description: AppDescription;
    try {
      description = await this.#describeBuild(app, build);
      steps.done("load");
      steps.done("describe");
    } catch (error) {
      steps.ended("DescribeFailed", describeError(error));
      return failure("DescribeFailed", describeError(error));
    }
    if (description.startFailure?.reason === "start-failed") {
      const message = `The app could not start: ${description.startFailure.message}`;
      steps.ended("StartFailed", message);
      return failure("StartFailed", message);
    }
    let release: () => void = () => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = this.#deployQueue;
    this.#deployQueue = before.then(() => mine);
    await before;
    this.#hold = mine;
    steps.done("hold");
    let previous:
      | { readonly app: string; readonly build: string; readonly description?: AppDescription }
      | undefined;
    let resume: () => void = () => {};
    let marker: DeployMarker = { build, until: Date.now() + DEPLOY_DEAD_AFTER_MS, applied: null };
    const mark = (next: DeployMarker) => {
      marker = next;
      this.ctx.storage.kv.put(DEPLOYING, marker);
    };
    let alive: ReturnType<typeof setInterval> | undefined;
    try {
      await this.#earlierInstanceDeploy();
      steps.done("another deploy");
      previous = await this.#active();
      mark(marker);
      alive = setInterval(
        () => mark({ ...marker, until: Date.now() + DEPLOY_DEAD_AFTER_MS }),
        DEPLOY_ALIVE_EVERY_MS,
      );
      resume = await this.#pauseHooks();
      steps.done("hooks");
      steps.done("drain", await this.#drain(previous));
      this.#stop("The app is being deployed again", "AfterDeploy");
      steps.done("stop");
      const migrateStarted = Date.now();
      const migrateRow = {
        id: crypto.randomUUID(),
        kind: "migrate" as const,
        name: "migrate",
        via: "deploy",
        callerUser: null,
        callerOrg: null,
        reference: null,
        traceId: null,
        version: build,
        startedAt: migrateStarted,
        statusCode: null,
        bytesOut: null,
      };
      const loadedAt = Date.now();
      const releaseMigrate = await this.#permit();
      const object = this.#app(app, build);
      const reported = await this.#copyBuild(object).catch(async (error: unknown) => {
        await releaseMigrate();
        throw error;
      });
      if (typeof reported === "string" && reported !== build) {
        await releaseMigrate();
        this.#wrongBuild(reported, build);
        throw new Error(wrongBuildMessage(reported, build));
      }
      const migrated: MigrateResult = await within(MIGRATE_MS, "migrate()", object.migrate())
        .finally(releaseMigrate)
        .catch((error: unknown) => {
          this.#invocation({
            ...migrateRow,
            durationMs: Date.now() - migrateStarted,
            outcome: "crashed",
            errorTag: error instanceof Error ? error.name : null,
            errorMessage: describeError(error),
          });
          throw error;
        });
      const migratedAt = Date.now();
      mark({ ...marker, applied: migrated.applied });
      const fullBefore = this.ctx.storage.kv.get<DatabaseFull>(DATABASE_FULL);
      if (fullBefore !== undefined)
        this.ctx.storage.kv.put(DATABASE_FULL, {
          bytes: fullBefore.bytes,
          limit: fullBefore.limit,
          at: fullBefore.at,
        } satisfies DatabaseFull);
      const unknown =
        (migrated as MigrateResult & { readonly unknown?: MigrateResult["applied"] }).unknown ?? [];
      this.#invocation({
        ...migrateRow,
        durationMs: Date.now() - migrateStarted,
        outcome: "ok",
        errorTag: unknown.length === 0 ? null : "UnknownMigrations",
        errorMessage: unknown.length === 0 ? null : unknownMigrationsMessage(unknown),
      });
      if (previous !== undefined && (this.env.DEPLOY_PAUSE_FOR_TEST_MS ?? 0) > 0)
        await new Promise<void>((resolve) =>
          setTimeout(resolve, this.env.DEPLOY_PAUSE_FOR_TEST_MS),
        );
      this.ctx.storage.kv.put(AWAITING_RECORD, { build, until: Date.now() + AWAITING_RECORD_MS });
      await this.#setActive({ app, build, description });
      this.#generation += 1;
      this.ctx.storage.kv.delete(DATABASE_AHEAD);
      this.#keepOnly(build);
      let failure = description.startFailure;
      let answeredBuild: string | null | undefined;
      try {
        const woke = await this.#wake(object, build, "deploy", {
          start: "cold",
          startMs: migratedAt - loadedAt,
        });
        answeredBuild = woke.status.build;
        if (typeof answeredBuild !== "string" || answeredBuild === build) {
          this.ctx.storage.kv.put(APP_WAKE, woke.status.next);
          failure = woke.status.failure;
          this.#noteStatus(woke.status, build);
          if (this.#databaseFull() !== undefined) await this.#cleanUpWhileFull({ app, build });
        }
      } catch (error) {
        this.ctx.storage.kv.put(RECHECK, Date.now() + RECHECK_MS);
        failure = description.startFailure ?? {
          reason: "start-failed",
          message: `The app's first start after this deploy failed: ${describeError(error)}`,
          settings: [],
          at: Date.now(),
        };
        this.#noteStart(failure, build);
      }
      if (typeof answeredBuild === "string" && answeredBuild !== build) {
        this.#wrongBuild(answeredBuild, build);
        await this.#setActive(previous);
        this.#generation += 1;
        if (this.ctx.storage.kv.get<{ readonly build: string }>(AWAITING_RECORD)?.build === build)
          this.ctx.storage.kv.delete(AWAITING_RECORD);
        throw new Error(wrongBuildMessage(answeredBuild, build));
      }
      await this.#rearm();
      steps.done("migrate and start");
      steps.ended(null, null);
      return { ok: true, value: { migrated, description, failure } };
    } catch (error) {
      steps.ended("DeployFailed", describeError(error));
      if (this.ctx.storage.kv.get<{ readonly build: string }>(AWAITING_RECORD)?.build === build)
        this.ctx.storage.kv.delete(AWAITING_RECORD);
      this.#stop("The new version failed to start", "AfterDeploy");
      if (previous !== undefined) this.#app(previous.app, previous.build);
      return failure("DeployFailed", describeError(error));
    } finally {
      if (alive !== undefined) clearInterval(alive);
      if (this.ctx.storage.kv.get<DeployMarker>(DEPLOYING)?.build === build)
        this.ctx.storage.kv.delete(DEPLOYING);
      if (this.#hold === mine) this.#hold = undefined;
      release();
      resume();
    }
  }

  async #earlierInstanceDeploy() {
    for (;;) {
      const marker = this.ctx.storage.kv.get<DeployMarker>(DEPLOYING);
      if (marker === undefined) return;
      if (Date.now() > marker.until) {
        this.#deployDied(marker);
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
    }
  }

  #deploySteps(build: string) {
    const id = crypto.randomUUID();
    const startedAt = Date.now();
    let last = startedAt;
    const taken: Array<string> = [];
    const write = (outcome: InvocationOutcome, errorTag: string | null, said: string | null) =>
      this.#invocation({
        id,
        kind: "internal",
        name: "deploy steps",
        via: "deploy",
        callerUser: null,
        callerOrg: null,
        reference: null,
        traceId: null,
        version: build,
        startedAt,
        durationMs: Date.now() - startedAt,
        outcome,
        statusCode: null,
        errorTag,
        errorMessage: [taken.join(", "), said]
          .filter((part) => part !== null && part !== "")
          .join("; "),
        bytesOut: null,
      });
    return {
      done: (step: string, detail?: string) => {
        const now = Date.now();
        taken.push(`${step} ${now - last} ms${detail === undefined ? "" : ` (${detail})`}`);
        last = now;
        write("running", null, null);
      },
      ended: (tag: string | null, said: string | null) =>
        write(tag === null ? "ok" : "error", tag, said),
    };
  }

  async #othersDeploy() {
    while (this.#hold === undefined) {
      const marker = this.ctx.storage.kv.get<DeployMarker>(DEPLOYING);
      if (marker === undefined) return;
      if (Date.now() > marker.until) {
        this.#deployDied(marker);
        return;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
    }
  }

  #reapDeadDeploy() {
    const marker = this.ctx.storage.kv.get<DeployMarker>(DEPLOYING);
    if (marker !== undefined && this.#hold === undefined && Date.now() > marker.until)
      this.#deployDied(marker);
  }

  #deployDied(marker: DeployMarker) {
    this.ctx.storage.kv.delete(DEPLOYING);
    const applied = marker.applied ?? [];
    if (applied.length > 0)
      this.ctx.storage.kv.put(DATABASE_AHEAD, {
        build: marker.build,
        applied,
        at: Date.now(),
      } satisfies DatabaseAhead);
    this.#invocation({
      id: crypto.randomUUID(),
      kind: "internal",
      name: "deploy died",
      via: "deploy",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: marker.build,
      startedAt: Date.now(),
      durationMs: 0,
      outcome: "error",
      statusCode: null,
      errorTag: applied.length > 0 ? "UnknownMigrations" : "DeployDied",
      errorMessage:
        applied.length > 0
          ? `A deploy of this version stopped before it was made active, after its migrations ran. ${unknownMigrationsMessage(applied)}`
          : "A deploy of this version stopped before it was made active, and before its migrations ran; nothing changed.",
      bytesOut: null,
    });
  }

  #databaseAhead(): DatabaseAhead | undefined {
    return this.ctx.storage.kv.get<DatabaseAhead>(DATABASE_AHEAD);
  }

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).hostname === "host.internal") return this.changes(request);
    if (this.#gone()) return new Response("Not found", { status: 404 });
    if (this.#suspended()) return platformStopResponse(platformStops.organizationNotNamed(), 403);
    await this.#hold;
    await this.#othersDeploy();
    const active = await this.#active();
    if (active === undefined) {
      console.log(
        `[apps-host app] ${request.method} ${new URL(request.url).pathname} answered 404: the app has no active version`,
      );
      return new Response("This app has no active version.", { status: 404 });
    }
    const full = this.#databaseFull();
    if (full !== undefined) {
      const message = this.#databaseFullMessage(full);
      const now = Date.now();
      const hour = now - (now % HOUR_MS);
      const counted = this.ctx.storage.kv.get<{ readonly hour: number; readonly count: number }>(
        DATABASE_FULL_REFUSALS,
      );
      const count = counted?.hour === hour ? counted.count + 1 : 1;
      this.ctx.storage.kv.put(DATABASE_FULL_REFUSALS, { hour, count });
      this.#invocation({
        ...describeCall(request, active.build),
        id: `database-full-refused-${hour}`,
        durationMs: 0,
        outcome: "refused",
        statusCode: 507,
        errorTag: "DatabaseFull",
        errorMessage:
          count === 1
            ? message
            : `${message} Executor refused ${count} requests in this hour while the database was full; this one row stands for all of them.`,
        bytesOut: null,
        traceId: null,
      });
      return new Response(JSON.stringify({ error: "DatabaseFull", message }), {
        status: 507,
        headers: { "content-type": "application/json" },
      });
    }
    const framed = request.headers.get(BODY_FRAMES_HEADER) !== null;
    const withheld = request.headers.has(AUTHORIZATION_WITHHELD_HEADER);
    if (framed || withheld) {
      const headers = new Headers(request.headers);
      headers.delete(BODY_FRAMES_HEADER);
      headers.delete(AUTHORIZATION_WITHHELD_HEADER);
      request = new Request(request, { headers });
    }
    const expected = parseJson<CallContext>(request.headers.get(CALL_HEADER))?.build;
    if (expected !== undefined && expected !== active.build) {
      this.#invocation({
        ...describeCall(request, active.build),
        id: crypto.randomUUID(),
        durationMs: 0,
        outcome: "refused",
        statusCode: 409,
        errorTag: "VersionChanged",
        errorMessage: platformStops.versionChanged().message,
        bytesOut: null,
        traceId: null,
      });
      return platformStopResponse(platformStops.versionChanged(), 409);
    }
    this.#opened();
    const alarmDuringCall = this.env.ALARM_DURING_CALLS_FOR_TEST_MS ?? 0;
    if (alarmDuringCall > 0) this.#recheckSoon(alarmDuringCall);
    this.#closeOrphanedCalls();
    const row = describeCall(request, active.build);
    const pinned = parseJson<CallPins>(request.headers.get(PINS_HEADER));
    const call: OpenCall = {
      row,
      cutOff: false,
      pins:
        row.kind === "tool" && pinned !== null && Array.isArray(pinned.accounts)
          ? { by: String(pinned.by), accounts: pinned.accounts.map(String) }
          : null,
    };
    await this.#abortCallForTest(call.row, "before-begin");
    const begun = this.#begin({
      ...call.row,
      durationMs: 0,
      outcome: "running",
      statusCode: null,
      errorTag: null,
      errorMessage: null,
      bytesOut: null,
    });
    if (begun === "elsewhere") {
      this.#closed();
      return platformStopResponse(platformStops.begunElsewhere(), 409);
    }
    if (typeof begun === "object") {
      this.#closed();
      return platformStopResponse(platformStops.notRecorded(begun.unrecorded), 503, {
        "retry-after": String(NOT_STARTED_RETRY_AFTER_SECONDS),
      });
    }
    await this.ctx.storage.sync();
    await this.#abortCallForTest(call.row, "after-begin");
    this.#calls.add(call);
    const stopped = new AbortController();
    this.#stopping.set(call.row.id, stopped);
    const record = (
      outcome: InvocationOutcome,
      statusCode: number | null,
      bytesOut: number | null,
      error?: unknown,
      failure?: { readonly tag: string; readonly message: string },
    ) => {
      this.#calls.delete(call);
      this.#stopping.delete(call.row.id);
      if (callCopy !== undefined)
        this.#suspect(
          defect?.message ?? (error === undefined ? null : describeError(error)),
          `call ${call.row.id} failed with the platform's refusal`,
          callCopy,
        );
      if (statusCode === 404)
        console.log(
          `[apps-host app] ${call.row.name} answered 404 from build ${call.row.version}, ${Date.now() - call.row.startedAt} ms after it began`,
        );
      if (this.#countedForTest(call.row.kind, CLOSES_LOST, this.env.CLOSES_LOST_FOR_TEST ?? 0))
        return;
      this.#invocation({
        ...call.row,
        ...started,
        durationMs: Date.now() - call.row.startedAt,
        outcome: call.cutOff ? "cut_off" : outcome,
        statusCode,
        defect,
        errorTag:
          error !== undefined
            ? error instanceof Error
              ? error.name
              : "Error"
            : (failure?.tag ?? startFailed ?? (withheld ? "AuthorizationWithheld" : null)),
        errorMessage:
          error !== undefined
            ? describeError(error)
            : failure !== undefined
              ? failure.message
              : startFailed !== undefined
                ? "The app could not start; the start row of the same time says why."
                : withheld
                  ? AUTHORIZATION_WITHHELD_MESSAGE
                  : null,
        bytesOut,
      });
    };
    let startFailed: string | undefined;
    let started: StartOf | undefined;
    let defect: AppDefect | null = null;
    let callCopy: number | undefined;
    let response: Response;
    if (this.env.MEASURES_USAGE === true) {
      const headers = new Headers(request.headers);
      headers.set(INVOCATION_HEADER, call.row.id);
      request = new Request(request, { headers });
    }
    let admitted: Admitted | undefined;
    try {
      admitted = await this.#admit(active.app, active.build);
      if (
        (this.env.ADMITTED_FAILING_FOR_TEST ?? 0) > 0 &&
        request.headers.get(ADMITTED_FAILING_HEADER) === "1"
      )
        throw new Error("The call failed after its start was admitted, for this test.");
      const loaded = { object: this.#app(active.app, active.build), fresh: admitted.fresh };
      callCopy = this.#copy;
      const limit = this.#firstResponseLimit(active.description);
      const deadline = new AbortController();
      const withDeadline = new Headers(request.headers);
      withDeadline.delete(PINS_HEADER);
      const context = parseJson<CallContext>(request.headers.get(CALL_HEADER));
      const firstResponseBy = Date.now() + limit.ms;
      if (context !== null)
        withDeadline.set(CALL_HEADER, JSON.stringify({ ...context, firstResponseBy }));
      const toApp = new Request(request, {
        headers: withDeadline,
        signal: AbortSignal.any([request.signal, deadline.signal, stopped.signal]),
        ...(request.body === null
          ? {}
          : { body: asDeclared(request.body, request.headers), duplex: "half" }),
      } as RequestInit);
      response = await this.#held(admitted, active.build, () =>
        within(
          limit.ms,
          "The app's reply",
          loaded.object.fetch(toApp).then((answered) => {
            if (Date.now() < firstResponseBy) return answered;
            void answered.body?.cancel().catch(() => undefined);
            throw new Error(`The app's reply did not answer within ${limit.ms} ms`);
          }),
        ).catch((error: unknown) => {
          if (error instanceof Error && error.message.includes("did not answer within")) {
            deadline.abort(error);
            throw new FirstResponseTimeout(
              limit.declared
                ? `The app did not start answering within ${limit.ms / 1000} s, the limit it declares for the time to its first response header (Http.declare({ firstResponse })), so Executor stopped waiting. This host allows up to ${limit.ceiling / 1000} s.`
                : `The app did not start answering within ${limit.ms / 1000} s, Executor's limit for the time to an app's first response header, so Executor stopped waiting. The body itself may then stream for as long as it needs. An app that needs longer before its first byte can declare a longer limit with Http.declare({ firstResponse }), up to ${limit.ceiling / 1000} s on this host.`,
            );
          }
          throw error;
        }),
      );
      started = startOf(loaded.fresh, this.#lastStartMs);
      if (
        call.row.kind === "request" &&
        this.#countedForTest("tool", RECORDS_PRUNED, this.env.RECORD_PRUNED_FOR_TEST ?? 0)
      )
        this.#records().forgetForTest(call.row.id);
      await this.#abortCallForTest(call.row, "after-answer");
    } catch (error) {
      if (error instanceof FirstResponseTimeout) {
        record("error", 504, null, undefined, { tag: error.name, message: error.message });
        this.#closed();
        return platformStopResponse(platformStops.firstResponse(error.message), 504);
      }
      const cpu = this.#cpuStop(error);
      if (cpu !== undefined) {
        record("crashed", 500, null, undefined, { tag: cpu.tag, message: cpu.message });
        this.#closed();
        return platformStopResponse(cpu, 500);
      }
      if (call.cutOff || error instanceof StartStopped) {
        const stop =
          call.cutOff && call.stoppedFor === "AfterSubrequests"
            ? platformStops.subrequestBudget()
            : platformStops.appStopped(
                error instanceof StartStopped
                  ? error.message
                  : (this.#stoppedBecause ?? "The app was stopped"),
              );
        record("cut_off", null, null, undefined, { tag: stop.tag, message: stop.message });
        this.#closed();
        return platformStopResponse(stop, 503);
      }
      record("crashed", null, null, error);
      this.#closed();
      return new Response(
        JSON.stringify({
          error: "AppHostFailed",
          message: `The app host failed the call. The app's records have the cause under call ${call.row.id}.`,
        }),
        {
          status: 502,
          headers: { "content-type": "application/json", [HOST_FAILURE_HEADER]: "1" },
        },
      );
    }
    const status = response.status;
    startFailed = response.headers.get(START_FAILURE_HEADER) ?? undefined;
    const redactedFailure = appFailureOf(response.headers);
    if (response.headers.has(APP_DEFECT_HEADER) || response.headers.has(APP_FAILURE_HEADER)) {
      defect = decodeAppDefect(response.headers.get(APP_DEFECT_HEADER));
      const headers = new Headers(response.headers);
      headers.delete(APP_DEFECT_HEADER);
      headers.delete(APP_FAILURE_HEADER);
      response = new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    if (response.body === null) {
      record(status >= 500 ? "error" : "ok", status, 0);
      this.#closed();
      return response;
    }
    let done = false;
    let bytes = 0;
    let peeked = "";
    const decoder = new TextDecoder();
    const finish = (error?: unknown) => {
      if (done) return;
      done = true;
      const outcome: InvocationOutcome =
        error !== undefined
          ? "crashed"
          : call.row.kind === "tool"
            ? redactedFailure !== null && status < 500
              ? "tool_error"
              : toolOutcome(status, peeked)
            : status >= 500
              ? "error"
              : "ok";
      record(
        outcome,
        status,
        bytes,
        error,
        outcome === "tool_error" ? recordedFailure(redactedFailure, peeked) : undefined,
      );
      this.#closed();
    };
    const reader = response.body.getReader();
    const emptied =
      framed &&
      this.#countedForTest(call.row.kind, ANSWERS_EMPTIED, this.env.ANSWERS_EMPTIED_FOR_TEST ?? 0);
    const body = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        try {
          const chunk = await reader.read();
          if (chunk.done && call.cutOff) {
            const stopped = new Error(
              `The app was stopped while it was answering (${stoppedWhy(call)}), so this response is incomplete.`,
            );
            finish(stopped);
            if (framed) {
              controller.enqueue(
                cutFrame(
                  call.stoppedFor === "AfterSubrequests"
                    ? platformStopFrame(platformStops.subrequestBudget())
                    : stopped.message,
                ),
              );
              controller.close();
            } else controller.error(stopped);
          } else if (chunk.done) {
            finish();
            if (framed && !this.#loseAnswerForTest(call.row.kind))
              controller.enqueue(completeFrame());
            controller.close();
          } else {
            bytes += chunk.value.byteLength;
            if (call.row.kind === "tool" && peeked.length < TOOL_RESULT_PEEK_BYTES)
              peeked += decoder.decode(chunk.value, { stream: true });
            if (!emptied) controller.enqueue(framed ? dataFrame(chunk.value) : chunk.value);
          }
        } catch (thrown) {
          const cpu = this.#cpuStop(thrown);
          const error = cpu === undefined ? thrown : new PlatformStopped(cpu);
          finish(
            cpu === undefined ? error : Object.assign(new Error(cpu.message), { name: cpu.tag }),
          );
          if (framed && cpu !== undefined) {
            controller.enqueue(cutFrame(platformStopFrame(cpu)));
            controller.close();
          } else if (framed) {
            controller.enqueue(
              cutFrame(
                call.cutOff && call.stoppedFor === "AfterSubrequests"
                  ? platformStopFrame(platformStops.subrequestBudget())
                  : call.cutOff
                    ? `The app was stopped while it was answering (${stoppedWhy(call)}), so this response is incomplete: ${describeError(error)}`
                    : `The app's response failed while it was being sent, so it is incomplete: ${describeError(error)}`,
              ),
            );
            controller.close();
          } else controller.error(error);
        }
      },
      cancel: (reason) => {
        finish();
        return reader.cancel(reason);
      },
    });
    if (!framed) {
      const passed = new Response(body, response);
      for (const reserved of RESERVED_RESPONSE_HEADERS) passed.headers.delete(reserved);
      return passed;
    }
    const headers = new Headers(response.headers);
    for (const reserved of RESERVED_RESPONSE_HEADERS) headers.delete(reserved);
    headers.set(BODY_FRAMES_HEADER, "1");
    const length = headers.get("content-length");
    headers.delete("content-length");
    if (length !== null) headers.set(BODY_LENGTH_HEADER, length);
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  changes(request: Request): Response {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket")
      return new Response("Expected a WebSocket.", { status: 426 });
    const pair = new (
      globalThis as unknown as { WebSocketPair: typeof WebSocketPairType }
    ).WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] } as ResponseInit);
  }

  async broadcast(event: "change" | "deployed"): Promise<void> {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        socket.send(event);
      } catch {}
    }
  }

  async webSocketMessage(): Promise<void> {}

  async webSocketClose(socket: WebSocket, code: number): Promise<void> {
    socket.close(code === 1005 || code === 1006 ? 1000 : code);
  }

  async setWake(at: number | null, build?: string): Promise<void> {
    const late = this.env.SET_WAKE_LATE_FOR_TEST;
    if (late != null && at !== null && at - Date.now() > late.beyondMs)
      await new Promise<void>((resolve) => setTimeout(resolve, late.lateMs));
    const copy = this.#copy;
    const replaced = () => this.#loaded === undefined || this.#copy !== copy;
    if (this.#gone() || replaced()) return;
    if (build !== undefined && (await this.#active())?.build !== build) return;
    const pause = this.env.SET_WAKE_PAUSE_FOR_TEST;
    if (pause != null && at !== null && at - Date.now() > pause.beyondMs)
      await new Promise<void>((resolve) => setTimeout(resolve, pause.pauseMs));
    if (replaced()) return;
    if (at !== null && at <= Date.now()) {
      if (this.#loaded !== undefined) this.#recheckSoon();
      return;
    }
    this.#wakeSeq += 1;
    const earlier = this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null;
    this.ctx.storage.kv.put(APP_WAKE, at);
    // external: a setWake carries no mark of the copy that sent it, so one a replaced copy of the same build sent can arrive after the copy that replaced it told its own; a wake moved later or cleared keeps a recheck at the time it replaced, where the app host reads the running copy's own next wake.
    if (earlier !== null && earlier > Date.now() && (at === null || at > earlier)) {
      const recheck = this.ctx.storage.kv.get<number | null>(RECHECK) ?? null;
      if (recheck === null || recheck > earlier) this.ctx.storage.kv.put(RECHECK, earlier);
    }
    this.#failAlarmWritesForTest(at);
    this.#fillDatabaseForTest(at);
    if (!(await this.#rearm()))
      throw new Error(
        "The app host could not set the app's alarm for this wake. Tell it again shortly.",
      );
  }

  async alarm(): Promise<void> {
    if (this.#gone()) {
      await this.#cleanUp();
      return;
    }
    if (this.#suspended()) {
      await this.#arm(null);
      return;
    }
    this.#silenceArmed = undefined;
    if (this.#callsOpen() > 0 && this.#hold === undefined) {
      if (!this.#wakeOrEventsDue()) {
        if (this.#loaded !== undefined) this.#probeIfSilent(false, this.#copy);
        await this.#armForWakeOrEventsOnly();
        return;
      }
      const open = this.#callsOpen();
      this.#invocation({
        id: crypto.randomUUID(),
        kind: "internal",
        name: "alarm during a call",
        via: "alarm",
        callerUser: null,
        callerOrg: null,
        reference: null,
        traceId: null,
        version: (await this.#active())?.build ?? null,
        startedAt: Date.now(),
        durationMs: 0,
        outcome: "ok",
        statusCode: null,
        errorTag: null,
        errorMessage: `A wake or account events fell due while ${open} call${open === 1 ? " was" : "s were"} open, so the app host went into the app during ${open === 1 ? "it" : "them"}.`,
        bytesOut: null,
      });
    }
    this.#closeOrphanedCalls();
    this.ctx.storage.kv.put(RECHECK, null);
    await this.#othersDeploy();
    if (this.#hold !== undefined) {
      this.#recheckSoon(RECHECK_MS);
      return;
    }
    const active = await this.#active();
    if (active === undefined) return;
    const generation = this.#generation;
    let copy: number | undefined;
    const superseded = () =>
      this.#hold !== undefined ||
      this.#generation !== generation ||
      (copy !== undefined && this.#copy !== copy);
    if (this.#databaseFull() !== undefined) {
      if (this.#databaseFull()?.cleanedAt === undefined) {
        if (await this.#cleanupNotYet()) return;
        await this.#cleanUpWhileFull(active);
      }
      if (this.#databaseFull() !== undefined) return;
    }
    const wakeAt = this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null;
    const eventsAt = this.ctx.storage.kv.get<number | null>(EVENTS_DUE) ?? null;
    const eventsDue = eventsAt !== null && eventsAt <= Date.now() && !this.#delivering;
    const fresh = this.#loaded !== active.build;
    const wakeDue = wakeAt !== null && wakeAt <= Date.now() + 5;
    const outboxAt = this.ctx.storage.kv.get<number>(EVENTS_RETRY);
    const outboxDue = outboxAt !== undefined && outboxAt <= Date.now() + 5;
    const idle = this.ctx.storage.kv.get<IdleCopy>(IDLE_COPY);
    if (
      fresh &&
      ((idle !== undefined && this.#open === 0) || this.#stoppedFor === "AfterSubrequests") &&
      !wakeDue &&
      !eventsDue &&
      !outboxDue &&
      this.ctx.storage.kv.get(EVENTS_HELD) === undefined
    ) {
      if (idle === "held") this.#idleCopyGone(active.app, active.build);
      this.ctx.storage.kv.delete(STATUS_FAILURES);
      this.ctx.storage.kv.delete(STATUS_RETRY_AT);
      await this.#rearm();
      return;
    }
    let wakeBlocked = false;
    let counted = false;
    if (fresh && wakeDue) {
      if (this.#wakeHeld() || (await this.#wakeRefused(active.build))) {
        if (!eventsDue && !outboxDue) return;
        wakeBlocked = true;
      } else {
        this.#countWake();
        counted = true;
      }
    }
    let admitted: Admitted | undefined;
    try {
      if (superseded()) {
        this.#recheckSoon(RECHECK_MS);
        return;
      }
      admitted = await this.#admit(active.app, active.build, "look");
      if (superseded()) {
        this.#recheckSoon(RECHECK_MS);
        return;
      }
      const app = this.#app(active.app, active.build, "look");
      copy = this.#copy;
      this.#startDelivery(active.app, active.build, app, copy);
      if ((this.env.SETTLE_FAILING_FOR_TEST ?? 0) > 0)
        throw new Error("The app's status check was refused for this test.");
      let wakeSeq = this.#wakeSeq;
      const putWake = (next: number | null) => {
        if (this.#wakeSeq === wakeSeq) this.ctx.storage.kv.put(APP_WAKE, next);
      };
      let settled: Settled = await this.#held(admitted, active.build, () =>
        this.#settleKeeping(app, active.build),
      );
      this.#notIdle();
      if ((this.env.ALARM_PAUSE_AFTER_SETTLE_FOR_TEST_MS ?? 0) > 0)
        await new Promise<void>((resolve) =>
          setTimeout(resolve, this.env.ALARM_PAUSE_AFTER_SETTLE_FOR_TEST_MS),
        );
      const started = startOf(admitted.fresh, this.#lastStartMs);
      this.ctx.storage.kv.delete(STATUS_FAILURES);
      this.ctx.storage.kv.delete(STATUS_RETRY_AT);
      this.#takeAnswer(settled, active.build, copy);
      await this.#forwardEvents(app, settled.events, active.build);
      if (superseded()) {
        this.#recheckSoon(RECHECK_MS);
        return;
      }
      if (!this.#noteStatus(settled.status, active.build)) {
        await this.#rearm();
        return;
      }
      if (
        this.#retirable(
          Math.max(this.#callsOpen(), settled.status.openCalls),
          settled.status.inFlight,
        )
      ) {
        await this.#retire();
        return;
      }
      this.#probeIfSilent(settled.status.inFlight, copy);
      this.#keepLoadedWithinLimit(active.app);
      if (settled.status.next !== null && settled.status.next <= Date.now() + 5) {
        if (wakeBlocked || (!counted && settled.status.reasons.includes("due"))) {
          if (wakeBlocked || this.#wakeHeld() || (await this.#wakeRefused(active.build))) {
            putWake(settled.status.next);
            this.ctx.storage.kv.put(
              RECHECK,
              this.ctx.storage.kv.get<number>(WAKE_HELD) ?? Date.now() + RECHECK_MS,
            );
            await this.#rearm();
            return;
          }
          this.#countWake();
          counted = true;
        }
        wakeSeq = this.#wakeSeq;
        settled = await this.#wake(
          app,
          active.build,
          counted ? "alarm" : "recheck",
          started,
          counted,
          settled.status.reasons,
        );
      }
      this.#keep((records) => records.prune(PRUNE_BUDGET));
      this.#pruneAdmissions();
      this.#closeUnanswered();
      if (superseded()) {
        this.#recheckSoon(RECHECK_MS);
        return;
      }
      const status = settled.status;
      if (!this.#noteStatus(status, active.build)) {
        await this.#rearm();
        return;
      }
      putWake(status.next);
      if (this.#open === 0 && this.#databaseFull() !== undefined) {
        if (this.#databaseFull()?.cleanedAt === undefined && !(await this.#cleanupNotYet()))
          await this.#cleanUpWhileFull(active);
        if (this.#databaseFull() !== undefined) {
          await this.#rearm();
          return;
        }
      }
      if (status.openCalls <= this.#calls.size) this.#closeCallsTheQuietCopyEnded();
      if (status.inFlight || status.openCalls > 0 || this.#open > 0) {
        if (status.inFlight || status.openCalls > 0)
          this.ctx.storage.kv.put(RECHECK, status.askAgainAt ?? Date.now() + RECHECK_MS);
        await this.#rearm();
        return;
      }
      await this.#rearm();
      if (superseded()) return;
      const gap = status.next === null ? Number.POSITIVE_INFINITY : status.next - Date.now();
      const idleGap = this.env.IDLE_GAP_MS ?? defaultHostLimits.idleGapMs;
      if (gap > idleGap && this.#open === 0 && this.#hold === undefined) {
        const quietUntil =
          this.#lastActive + (this.env.IDLE_HOLD_MS ?? defaultHostLimits.idleHoldMs);
        if (quietUntil > Date.now()) {
          this.ctx.storage.kv.put(RECHECK, quietUntil);
          this.ctx.storage.kv.put<IdleCopy>(IDLE_COPY, "held");
          await this.#rearm();
          return;
        }
        this.#stop("The app is idle", "AfterIdle");
        this.#invocation({
          id: crypto.randomUUID(),
          kind: "internal",
          name: "let go",
          via: "host",
          callerUser: null,
          callerOrg: null,
          reference: null,
          traceId: null,
          version: active.build,
          startedAt: Date.now(),
          durationMs: 0,
          outcome: "ok",
          statusCode: null,
          errorTag: "Idle",
          errorMessage:
            status.next === null
              ? "Let go while idle, with nothing due; it starts again on its next call."
              : `Let go while idle; it starts again on its next call or at its next wake, ${new Date(status.next).toISOString()}.`,
          bytesOut: null,
        });
      }
    } catch (error) {
      if (superseded()) {
        this.#recheckSoon(RECHECK_MS);
        return;
      }
      const failures = (this.ctx.storage.kv.get<number>(STATUS_FAILURES) ?? 0) + 1;
      this.ctx.storage.kv.put(STATUS_FAILURES, failures);
      const delay = Math.min(STATUS_RETRY_CEILING_MS, RECHECK_MS * 2 ** (failures - 1));
      this.ctx.storage.kv.put(RECHECK, Date.now() + delay);
      this.ctx.storage.kv.put(STATUS_RETRY_AT, Date.now() + delay);
      this.#invocation({
        id: crypto.randomUUID(),
        kind: "internal",
        name: "status check failed",
        via: "alarm",
        callerUser: null,
        callerOrg: null,
        reference: null,
        traceId: null,
        version: this.#loaded ?? null,
        startedAt: Date.now(),
        durationMs: 0,
        outcome: "error",
        statusCode: null,
        errorTag: error instanceof Error ? error.name : "Error",
        errorMessage: `The app host could not check this app's status (${failures} in a row), so it asks again in ${Math.round(delay / 1000)} s. ${describeError(error)}`,
        bytesOut: null,
      });
      await this.#rearm();
    }
  }

  async accountEvents(): Promise<void> {
    if (this.#gone()) return;
    this.#rings += 1;
    this.ctx.storage.kv.put(EVENTS_DUE, Date.now());
    this.#recheckSoon();
  }

  async restart(): Promise<Result<null>> {
    if (this.#gone())
      return failure(
        "AppRemoved",
        "This app is being removed, so it is not deployed or run again.",
      );
    let release: () => void = () => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = this.#deployQueue;
    this.#deployQueue = before.then(() => mine);
    await before;
    this.#hold = mine;
    try {
      return await this.#restartHeld();
    } finally {
      if (this.#hold === mine) this.#hold = undefined;
      release();
    }
  }

  async #restartHeld(): Promise<Result<null>> {
    const startedAt = Date.now();
    let step = "pausing its hooks";
    try {
      const resume = await this.#pauseHooks();
      try {
        step = "draining its open calls";
        const active = await this.#active();
        await this.#drain(active);
        step = "stopping its copy";
        this.#stop("The app's settings changed", "AfterSettingsChange");
      } finally {
        resume();
      }
      return { ok: true, value: null };
    } catch (error) {
      const message = `The app could not be restarted for its new settings while ${step}: ${describeError(error)}`;
      this.#invocation({
        id: crypto.randomUUID(),
        kind: "internal",
        name: "restart",
        via: "host",
        callerUser: null,
        callerOrg: null,
        reference: null,
        traceId: null,
        version: (await this.#active().catch(() => undefined))?.build ?? null,
        startedAt,
        durationMs: Date.now() - startedAt,
        outcome: "crashed",
        statusCode: null,
        errorTag: "RestartFailed",
        errorMessage: message,
        bytesOut: null,
      });
      return failure("RestartFailed", message);
    }
  }

  async checkSetting(setting: string): Promise<Result<CheckResult>> {
    return this.#internalCall(`check:${setting}`, "CheckFailed", (app, call) =>
      app.check({ setting }, call),
    );
  }

  #filesLedger: ReturnType<typeof filesLedger> | undefined;

  async #ledger() {
    const appBytes = this.env.APP_FILE_APP_BYTES;
    const writeBytes = this.env.APP_FILE_WRITE_BYTES;
    const app = this.#appId ?? (await this.#active())?.app ?? this.ctx.id.name;
    if (appBytes === undefined || writeBytes === undefined || app === undefined) return undefined;
    this.#filesLedger ??= filesLedger({
      storage: this.ctx.storage.kv,
      appBytes,
      writeBytes,
      now: Date.now,
      id: () => crypto.randomUUID(),
      recount: async () => {
        const response = await this.env.CONTROL.fetch(
          `https://control.internal/files/${encodeURIComponent(app)}/usage`,
          { method: "POST" },
        );
        const answer = (await response.json()) as Result<number>;
        return answer.ok ? answer.value : null;
      },
    });
    return this.#filesLedger;
  }

  readonly #filesLock = filesLock({ now: Date.now, id: () => crypto.randomUUID() });

  async filesBegin(kind: FilesChange): Promise<FilesBegun> {
    const held = await this.#filesLock.acquire();
    try {
      const ledger = await this.#ledger();
      if (held.tookOver) ledger?.forget();
      const ticket =
        kind === "change" || ledger === undefined ? null : await ledger.reserve(kind === "copy");
      return { hold: held.id, ticket: ticket?.id ?? null, room: ticket?.room ?? null };
    } catch (error) {
      this.#filesLock.release(held.id);
      throw error;
    }
  }

  async filesEnd(begun: FilesBegun, change: number | null): Promise<void> {
    try {
      (await this.#ledger())?.settle(begun.ticket, change);
    } finally {
      this.#filesLock.release(begun.hold);
    }
  }

  async tokenContext(
    invocation: string | null,
    account: AccountRef,
  ): Promise<{
    readonly hostCaller: string | null;
    readonly pins: CallPins | null;
    readonly hostCall: string;
    readonly delivering: string | null;
    readonly checking: boolean;
  }> {
    const called = invocation === null ? undefined : this.#callFor(invocation);
    return {
      hostCaller: called?.row.callerUser ?? null,
      pins: called?.pins ?? null,
      hostCall:
        invocation === null
          ? "outside any call"
          : (this.#hostCalls.get(invocation) ??
            (called === undefined
              ? "unrecorded call"
              : `${called.row.kind}:${called.row.name ?? ""}`)),
      delivering: this.#deliveringFor(account),
      checking: this.#checkingFor(account),
    };
  }

  #callFor(invocation: string) {
    for (const call of this.#calls) if (call.row.id === invocation) return call;
    return undefined;
  }

  #deliveringFor(account: AccountRef): string | null {
    const event = this.#deliveringEvent;
    if (event === undefined || event.kind !== "unlinking") return null;
    const same =
      account.accountId !== undefined &&
      account.accountId === event.account.accountId &&
      account.name === event.account.name &&
      account.owner.kind === event.account.owner.kind &&
      (account.owner.kind === "app" ||
        (event.account.owner.kind === "user" &&
          account.owner.userId === event.account.owner.userId));
    return same ? event.id : null;
  }

  #checkingFor(account: AccountRef): boolean {
    const event = this.#deliveringEvent;
    return [...this.#checking, ...(event?.kind === "linked" ? [event.account] : [])].some(
      (checked) =>
        checked.name === account.name &&
        checked.owner.kind === account.owner.kind &&
        (account.owner.kind === "app" ||
          (checked.owner.kind === "user" && checked.owner.userId === account.owner.userId)),
    );
  }

  async checkCredential(
    account: AccountRef,
    credential: AccountCredential,
  ): Promise<Result<AccountProfile>> {
    return this.#internalCall(`check:${account.name}`, "ProfileFailed", (app, call) =>
      app.checkCredential(account, credential, call),
    );
  }

  async readProfile(account: AccountRef): Promise<Result<AccountProfile>> {
    this.#checking.add(account);
    try {
      return await this.#internalCall(`profile:${account.name}`, "ProfileFailed", (app, call) =>
        app.checkAccount(account, call),
      );
    } finally {
      this.#checking.delete(account);
    }
  }

  async #internalCall<A>(
    name: string,
    failed: string,
    call: (app: AppObject, hostCall: HostCall) => Promise<Result<A>>,
  ): Promise<Result<A>> {
    if (this.#gone()) return failure("AppUnavailable", "This app has no active version.");
    if (this.#suspended())
      return failure("OrganizationNotNamed", platformStops.organizationNotNamed().message);
    await this.#hold;
    await this.#othersDeploy();
    const active = await this.#active();
    if (active === undefined) return failure("NotDeployed", "The app has no running version.");
    const startedAt = Date.now();
    const row = {
      id: crypto.randomUUID(),
      kind: "internal" as const,
      name,
      via: "executor",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: active.build,
      startedAt,
      statusCode: null,
      bytesOut: null,
    };
    this.#opened();
    this.#hostCalls.set(row.id, name);
    let admitted: Admitted | undefined;
    try {
      admitted = await this.#admit(active.app, active.build);
      const answer = await within(
        WAKE_MS,
        `${name}()`,
        this.#held(admitted, active.build, () =>
          call(this.#app(active.app, active.build), { invocation: row.id }),
        ),
      );
      this.#invocation({
        ...row,
        durationMs: Date.now() - startedAt,
        outcome: answer.ok ? "ok" : "error",
        errorTag: answer.ok ? null : answer.error.reason,
        errorMessage: answer.ok ? null : answer.error.message,
      });
      return answer;
    } catch (error) {
      this.#invocation({
        ...row,
        durationMs: Date.now() - startedAt,
        outcome: "crashed",
        errorTag: error instanceof Error ? error.name : null,
        errorMessage: describeError(error),
      });
      return failure(failed, describeError(error));
    } finally {
      this.#hostCalls.delete(row.id);
      this.#closed();
    }
  }

  async #wake(
    app: AppObject,
    build: string,
    via: "alarm" | "recheck" | "deploy",
    started: StartOf,
    counted = false,
    reasons: ReadonlyArray<string> | null = null,
  ): Promise<Settled> {
    const startedAt = Date.now();
    if (counted) this.#spaceFrom(startedAt);
    const row = {
      ...started,
      id: crypto.randomUUID(),
      kind: "wake" as const,
      name: "wake",
      via,
      reasons,
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: build,
      startedAt,
      statusCode: null,
      bytesOut: null,
    };
    try {
      const settled = await this.#keepLate(
        app.wake(),
        WAKE_MS,
        "wake()",
        build,
        via === "alarm" && (this.env.WAKE_LATE_FOR_TEST ?? 0) > 0,
      );
      if (via === "deploy" && this.#loaded === build) this.#started = build;
      this.#used();
      const ahead = this.#databaseAhead();
      this.#invocation({
        ...row,
        durationMs: Date.now() - startedAt,
        outcome: "ok",
        errorTag: ahead === undefined ? null : "UnknownMigrations",
        errorMessage: ahead === undefined ? null : unknownMigrationsMessage(ahead.applied),
      });
      this.#awaitTail(row.id, startedAt);
      this.#takeAnswer(settled, build);
      await this.#forwardEvents(app, settled.events, build);
      return settled;
    } catch (error) {
      this.#invocation({
        ...row,
        durationMs: Date.now() - startedAt,
        outcome: "crashed",
        errorTag: error instanceof Error ? error.name : null,
        errorMessage: describeError(error),
      });
      this.#awaitTail(row.id, startedAt);
      throw error;
    }
  }

  async records(request: RecordsRequest): Promise<Result<unknown>> {
    if (this.#gone()) return failure("AppUnavailable", "This app has no active version.");
    if (READS.has(request.op)) {
      await this.#takeBeforeRead();
      this.#closeUnanswered();
    }
    switch (request.op) {
      case "calls":
        return { ok: true, value: this.#records().calls(request.filter) };
      case "health": {
        if (request.recheck === true) await this.#hold;
        const active =
          request.recheck === true && !this.#suspended() ? await this.#active() : undefined;
        if (
          active !== undefined &&
          this.#databaseFull() !== undefined &&
          Date.now() - this.#lastFullRecheck >= DATABASE_RECHECK_THROTTLE_MS
        ) {
          this.#lastFullRecheck = Date.now();
          await this.#cleanUpWhileFull(active);
        }
        this.#reapDeadDeploy();
        return { ok: true, value: this.#health() };
      }
      case "note":
        if (request.row.outcome !== "awaiting_approval" && request.row.outcome !== "denied")
          return failure("NoteRefused", "Only a call that never reached the app is noted.");
        this.#invocation(request.row);
        return { ok: true, value: null };
      case "undelivered":
        return {
          ok: true,
          value: this.#records().undelivered(request.invocation, request.status, Date.now()),
        };
      case "answered":
        return {
          ok: true,
          value: this.#records().answered(
            request.invocation,
            request.outcome,
            request.status,
            request.durationMs,
          ),
        };
      case "lost":
        this.#countLost(request.error);
        return { ok: true, value: null };
      case "pageBuilt": {
        const took = request.installMs + request.buildMs;
        this.#invocation({
          id: crypto.randomUUID(),
          kind: "internal",
          name: "page built",
          via: "deploy",
          callerUser: null,
          callerOrg: null,
          reference: request.version,
          traceId: null,
          version: request.build,
          startedAt: Date.now() - took,
          durationMs: took,
          outcome: "ok",
          statusCode: null,
          errorTag: null,
          errorMessage: [
            request.builtIn === true
              ? `Executor built the app's page (ui/) with its own build, beside the app's server code, in ${seconds(request.buildMs)}; ${request.files} files, ${formatBytes(request.bytes)}.`
              : `Executor built the app's page (ui/) in a sandbox: installing its packages took ${seconds(request.installMs)} and vite build ${seconds(request.buildMs)}; ${request.files} files, ${formatBytes(request.bytes)}.`,
            ...(request.warnings ?? []),
          ].join(" "),
          bytesOut: request.bytes,
          page: { installMs: request.installMs, buildMs: request.buildMs },
        });
        return { ok: true, value: null };
      }
      case "runs":
        return { ok: true, value: this.#records().runs(request.filter) };
      case "run": {
        const found = this.#records().run(request.run);
        if (found !== undefined) return { ok: true, value: found };
        return await this.#runMissing(request.run);
      }
      case "trace": {
        const found = this.#records().trace(request.trace, {
          span: request.span,
          full: request.full,
        });
        if (found !== undefined) return { ok: true, value: found };
        const gone = this.#records().removed("trace", request.trace);
        return gone === undefined
          ? failure("TraceNotFound", `No trace ${request.trace} is recorded.`)
          : failure(
              "TraceCleanedUp",
              gone.reason === "cap"
                ? `Trace ${request.trace} ended on ${isoDay(gone.endedAt)} and was removed on ${isoDay(gone.removedAt)} to keep this app's records under ${formatBytes(this.#records().capBytes)}, oldest first.`
                : `Trace ${request.trace} ended on ${isoDay(gone.endedAt)} and was cleaned up on ${isoDay(gone.removedAt)}: Executor keeps a trace ${RETENTION.callsMs / DAY} days, ${RETENTION.failedMs / DAY} if it failed.`,
            );
      }
      case "query":
        return this.#records().query(request.sql, request.params);
      case "database":
        return this.#intoApp("query", request.op, (app) =>
          app.query?.({
            sql: request.sql,
            params: request.params,
            maxRows: READ_LIMITS.maxRows,
            maxBytes: READ_LIMITS.maxBytes,
            maxCellChars: READ_LIMITS.maxCellChars,
          }),
        );
      case "runJob":
        return this.#intoApp("run-control", request.op, (app) =>
          app.runJob?.({ name: request.job }),
        );
      case "cancel":
      case "rerun": {
        const run = parseRunKey(request.run);
        if (run === undefined) return failure("RunNotFound", `${request.run} is not a run id.`);
        return this.#intoApp("run-control", request.op, (app) =>
          request.op === "cancel" ? app.cancelRun?.(run) : app.rerunRun?.(run),
        );
      }
    }
  }

  async #intoApp(
    kind: InvocationKind,
    name: string,
    act: (app: AppObject) => Promise<Result<unknown>> | undefined,
  ): Promise<Result<unknown>> {
    if (this.#gone()) return failure("AppUnavailable", "This app has no active version.");
    if (this.#suspended())
      return failure("OrganizationNotNamed", platformStops.organizationNotNamed().message);
    await this.#hold;
    await this.#othersDeploy();
    const active = await this.#active();
    if (active === undefined) return failure("AppUnavailable", "This app has no active version.");
    const startedAt = Date.now();
    const full = name === "runJob" || name === "rerun" ? this.#databaseFull() : undefined;
    if (full !== undefined) {
      const message = this.#databaseFullMessage(full);
      this.#invocation({
        id: crypto.randomUUID(),
        kind,
        name,
        via: "executor",
        callerUser: null,
        callerOrg: null,
        reference: null,
        traceId: null,
        version: active.build,
        startedAt,
        durationMs: 0,
        outcome: "refused",
        statusCode: 507,
        errorTag: "DatabaseFull",
        errorMessage: message,
        bytesOut: null,
      });
      return failure("DatabaseFull", message);
    }
    const row = {
      id: crypto.randomUUID(),
      kind,
      name,
      via: "executor",
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: active.build,
      startedAt,
      statusCode: null,
      bytesOut: null,
    };
    this.#opened();
    let admitted: Admitted | undefined;
    try {
      admitted = await this.#admit(active.app, active.build);
      const result = await this.#held(admitted, active.build, () =>
        Promise.resolve(act(this.#app(active.app, active.build))),
      );
      const answer =
        result ??
        failure("Unsupported", "This app was built with a version of apps that cannot do this.");
      this.#invocation({
        ...row,
        durationMs: Date.now() - startedAt,
        outcome: answer.ok ? "ok" : "error",
        errorTag: answer.ok ? null : answer.error.reason,
        errorMessage: answer.ok ? null : answer.error.message,
      });
      return answer;
    } catch (error) {
      this.#invocation({
        ...row,
        durationMs: Date.now() - startedAt,
        outcome: "crashed",
        errorTag: error instanceof Error ? error.name : null,
        errorMessage: describeError(error),
      });
      return failure("AppUnavailable", describeError(error));
    } finally {
      this.#closed();
    }
  }

  readonly #publicWrites = memoryPublicRateLimit({ limits: cloudPublicRateLimits });

  admitPublicWrite(address: string): Promise<Admission> {
    return Effect.runPromise(
      this.#publicWrites.admit({ app: this.ctx.id.toString(), address, method: "POST" }),
    );
  }

  stopCall(invocation: string): void {
    this.#stopping.get(invocation)?.abort();
  }

  async touch(missed?: { readonly failures: number; readonly error: string }): Promise<void> {
    if (this.#gone()) return;
    const failing = this.env.FAILED_TOUCHES_FOR_TEST ?? 0;
    const failed = this.ctx.storage.kv.get<number>(FAILED_TOUCHES) ?? 0;
    if (failed < failing) {
      this.ctx.storage.kv.put(FAILED_TOUCHES, failed + 1);
      throw new Error(`This touch was made to fail for a test (${failed + 1} of ${failing}).`);
    }
    await this.ctx.storage.getAlarm();
    if (missed !== undefined)
      this.#invocation({
        id: crypto.randomUUID(),
        kind: "internal",
        name: "wake retried",
        via: "host",
        callerUser: null,
        callerOrg: null,
        reference: null,
        traceId: null,
        version: (await this.#active())?.build ?? null,
        startedAt: Date.now(),
        durationMs: 0,
        outcome: "error",
        statusCode: null,
        errorTag: "WakeTouchFailed",
        errorMessage: `The wake book could not reach this app ${missed.failures} time${missed.failures === 1 ? "" : "s"} when its wake fell due, so the wake ran late. The last failure: ${missed.error}`,
        bytesOut: null,
      });
  }

  async running(): Promise<RunningBuild | null> {
    const active = await this.ctx.storage.get<RunningBuild & { readonly app: string }>(ACTIVE);
    if (active === undefined) return null;
    const full = this.#databaseFull();
    return {
      build: active.build,
      description: active.description,
      databaseFull:
        full === undefined ? null : { ...full, message: this.#databaseFullMessage(full) },
    };
  }

  #gone(): boolean {
    if (this.#removed) return true;
    if (this.ctx.storage.kv.get(REMOVING) === undefined) return false;
    this.#removed = true;
    return true;
  }

  async remove(): Promise<Result<null>> {
    if (this.#gone()) {
      await this.#cleanUp();
      return { ok: true, value: null };
    }
    let release: () => void = () => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = this.#deployQueue;
    this.#deployQueue = before.then(() => mine);
    await before;
    this.#hold = mine;
    try {
      const app = this.#appId ?? (await this.#active())?.app;
      await this.#drain();
      if ((this.env.REMOVAL_MARK_FAILING_FOR_TEST ?? 0) > 0)
        throw new Error("The removal could not be recorded, for this test.");
      this.ctx.storage.kv.put(REMOVING, { app: app ?? null, failures: 0 });
      await this.#setActive(undefined);
      await this.ctx.storage.sync();
      this.#removed = true;
    } catch (error) {
      return failure("RemoveFailed", describeError(error));
    } finally {
      if (this.#hold === mine) this.#hold = undefined;
      release();
    }
    await this.#cleanUp();
    return { ok: true, value: null };
  }

  async #purgeFiles(app: string): Promise<void> {
    const purged = await this.env.CONTROL.fetch(
      `https://control.internal/files/${encodeURIComponent(app)}/purge`,
      { method: "POST" },
    );
    const answer = (await purged.json().catch(() => null)) as {
      readonly ok?: unknown;
      readonly error?: { readonly message?: unknown };
    } | null;
    if (!purged.ok || answer?.ok !== true)
      throw new Error(
        `the app's files could not be removed (${purged.status}${typeof answer?.error?.message === "string" ? `: ${answer.error.message}` : ""})`,
      );
  }

  async #cleanUp(): Promise<void> {
    const mark = this.ctx.storage.kv.get<{
      readonly app: string | null;
      readonly failures: number;
    }>(REMOVING);
    if (mark === undefined) return;
    let step = "stop the copy";
    console.log(
      `[apps-host] removing ${mark.app ?? "an app"}: cleaning up (attempt ${mark.failures + 1}), with ${this.#calls.size} calls open`,
    );
    try {
      await this.#pauseHooks();
      for (const call of this.#calls) call.cutOff = true;
      for (const stopping of this.#stopping.values()) stopping.abort();
      this.#stop("The app was removed", "AfterRemoval");
      if (mark.app !== null) {
        step = "remove the app's files";
        await this.#purgeFiles(mark.app);
      }
      step = "delete the app's database";
      this.ctx.facets.delete(FACET);
      if (mark.app !== null && this.env.WAKES !== undefined) {
        step = "forget the app's wakes";
        await this.env.WAKES.getByName(WAKE_BOOK).forget(mark.app);
      }
      step = "delete the app host's own records";
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
    } catch (error) {
      const failures = mark.failures + 1;
      const wait = Math.min(REMOVAL_RETRY_MS * 2 ** (failures - 1), REMOVAL_RETRY_CAP_MS);
      console.error(
        `[apps-host] removing ${mark.app ?? "an app"}: attempt ${failures} could not ${step}: ${describeError(error)}; trying again in ${wait / 1000} s`,
      );
      this.ctx.storage.kv.put(REMOVING, { ...mark, failures });
      await this.ctx.storage.setAlarm(Date.now() + wait);
    }
  }
}

const TOUCH_BATCH = 20;

// external: workerd lets requests to one Durable Object share a promise but not different objects in one isolate, so the gate on starting apps is its own object.
export class StartGate extends DurableObject<Environment> {
  #permits: Semaphore.Semaphore | undefined;
  readonly #leases = new Map<string, ReturnType<typeof setTimeout>>();

  async acquire(): Promise<string> {
    this.#permits ??= Semaphore.makeUnsafe(this.env.STARTS_AT_ONCE);
    await Effect.runPromise(this.#permits.take(1));
    const lease = crypto.randomUUID();
    this.#leases.set(
      lease,
      setTimeout(() => void this.release(lease), START_LEASE_MS),
    );
    return lease;
  }

  async release(lease: string): Promise<void> {
    const timer = this.#leases.get(lease);
    if (timer === undefined || this.#permits === undefined) return;
    clearTimeout(timer);
    this.#leases.delete(lease);
    await Effect.runPromise(this.#permits.release(1));
  }
}
const BOOK_REFRESH_MS = 60_000;
const TOUCH_RETRY_MS = 5_000;

// external: workerd runs a Durable Object's alarm only once something reaches the object again after the process restarts, so one book keeps each app's next wake and touches the due ones.
export class WakeBook extends DurableObject<Environment> {
  #ready = false;

  #sql() {
    if (!this.#ready) {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS wakes (app TEXT PRIMARY KEY, at INTEGER)",
      );
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS missed_touches (app TEXT PRIMARY KEY, failures INTEGER NOT NULL, error TEXT NOT NULL)",
      );
      this.#ready = true;
    }
    return this.ctx.storage.sql;
  }

  #row(app: string): { readonly at: number | null } | undefined {
    const rows = this.#sql()
      .exec<{ at: number | null }>("SELECT at FROM wakes WHERE app = ?", app)
      .toArray();
    return rows[0];
  }

  async book(app: string, at: number | null): Promise<void> {
    const current = this.#row(app);
    const now = Date.now();
    const stale =
      current?.at === null || current?.at === undefined || current.at < now - BOOK_REFRESH_MS;
    const write =
      at === null
        ? current !== undefined && current.at !== null && current.at > now
        : current === undefined || stale || at < (current.at ?? Number.POSITIVE_INFINITY);
    if (!write) return;
    this.#sql().exec(
      "INSERT INTO wakes (app, at) VALUES (?, ?) ON CONFLICT (app) DO UPDATE SET at = excluded.at",
      app,
      at,
    );
  }

  async forget(app: string): Promise<void> {
    this.#sql().exec("DELETE FROM wakes WHERE app = ?", app);
  }

  async start(
    active: ReadonlyArray<string>,
    restart?: HostRestart,
  ): Promise<{ readonly due: number; readonly later: number }> {
    if (restart === undefined)
      await Promise.all(
        active.map((app) =>
          this.env.APPS.getByName(app)
            .forgetEarlierProcess()
            .catch((error: unknown) =>
              console.error(
                `An earlier process's mark on ${app} was not cleared: ${describeError(error)}`,
              ),
            ),
        ),
      );
    if (restart !== undefined)
      await Promise.all(
        active.map((app) =>
          this.env.APPS.getByName(app)
            .noteRestart(restart)
            .catch((error: unknown) =>
              console.error(`The restart row for ${app} was not written: ${describeError(error)}`),
            ),
        ),
      );
    const known = new Set(
      this.#sql()
        .exec<{ app: string }>("SELECT app FROM wakes")
        .toArray()
        .map((row) => row.app),
    );
    const wanted = new Set(active);
    for (const app of known) if (!wanted.has(app)) await this.forget(app);
    for (const app of wanted)
      if (!known.has(app)) this.#sql().exec("INSERT INTO wakes (app, at) VALUES (?, 0)", app);
    const now = Date.now();
    const [counts] = this.#sql()
      .exec<{ due: number; later: number }>(
        "SELECT COALESCE(SUM(at <= ?), 0) AS due, COALESCE(SUM(at > ?), 0) AS later FROM wakes WHERE at IS NOT NULL",
        now,
        now,
      )
      .toArray();
    await this.#next();
    return { due: counts?.due ?? 0, later: counts?.later ?? 0 };
  }

  async #next() {
    const [soonest] = this.#sql()
      .exec<{ at: number }>("SELECT MIN(at) AS at FROM wakes WHERE at IS NOT NULL")
      .toArray();
    if (soonest?.at === null || soonest?.at === undefined) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(soonest.at, Date.now() + 5));
  }

  async alarm(): Promise<void> {
    const due = this.#sql()
      .exec<{ app: string; at: number }>(
        "SELECT app, at FROM wakes WHERE at IS NOT NULL AND at <= ? ORDER BY at LIMIT ?",
        Date.now() + 5,
        TOUCH_BATCH,
      )
      .toArray();
    const apps = this.env.APPS;
    await Effect.runPromise(
      Effect.forEach(
        due,
        ({ app, at }) =>
          Effect.tryPromise(() => apps.getByName(app).touch(this.#missed(app))).pipe(
            Effect.match({
              onSuccess: () => {
                this.#sql().exec("DELETE FROM missed_touches WHERE app = ?", app);
                this.#sql().exec("UPDATE wakes SET at = NULL WHERE app = ? AND at = ?", app, at);
              },
              onFailure: (error) => {
                const reason = describeError(error.cause ?? error);
                console.error(
                  `wake touch failed: the wake book could not reach ${app} when its wake fell due; it tries again in ${TOUCH_RETRY_MS / 1000} s. ${reason}`,
                );
                this.#sql().exec(
                  "INSERT INTO missed_touches (app, failures, error) VALUES (?, 1, ?) ON CONFLICT (app) DO UPDATE SET failures = failures + 1, error = excluded.error",
                  app,
                  reason,
                );
                this.#sql().exec(
                  "UPDATE wakes SET at = ? WHERE app = ? AND at = ?",
                  Date.now() + TOUCH_RETRY_MS,
                  app,
                  at,
                );
              },
            }),
          ),
        { concurrency: TOUCH_BATCH, discard: true },
      ),
    );
    await this.#next();
  }

  #missed(app: string): { readonly failures: number; readonly error: string } | undefined {
    return this.#sql()
      .exec<{ failures: number; error: string }>(
        "SELECT failures, error FROM missed_touches WHERE app = ?",
        app,
      )
      .toArray()[0];
  }
}

const hookResult = (answer: unknown): AccountEventResult => {
  if (typeof answer !== "object" || answer === null) return failure("HookFailed", NOT_A_RESULT);
  const { ok, error, profile } = answer as {
    readonly ok?: unknown;
    readonly error?: unknown;
    readonly profile?: unknown;
  };
  const carried =
    typeof profile === "object" && profile !== null ? { profile: profile as AccountProfile } : {};
  if (ok === true) return { ok: true, ...carried };
  const reason =
    typeof error === "object" && error !== null
      ? (error as { reason?: unknown }).reason
      : undefined;
  const message =
    typeof error === "object" && error !== null
      ? (error as { message?: unknown }).message
      : undefined;
  return ok === false && typeof reason === "string" && typeof message === "string"
    ? { ...failure(hookTag(reason === "HookFailed" ? message : reason), ""), ...carried }
    : failure("HookFailed", NOT_A_RESULT);
};

const hookTag = (tag: string | undefined): string =>
  tag !== undefined && /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/u.test(tag) ? tag : "HookFailed";

const CONTROL_CALL_MS = 10_000;

const controlCall = <A>(env: Environment, pathname: string, body: unknown): Promise<A> =>
  within(
    CONTROL_CALL_MS,
    `The host's control plane at ${pathname}`,
    (async () => {
      const response = await env.CONTROL.fetch(`https://control.internal${pathname}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(`The host's control plane answered ${response.status}`);
      return (await response.json()) as A;
    })(),
  );

// external: when the platform ends an app's code for its CPU or time limit, the only trace a host sees is the error text of the invocation it cut.
const UNANSWERED_GRACE_MS = 60_000;

const limitsOf = (env: Environment) =>
  [
    env.APP_CPU_MS === undefined ? undefined : `CPU ${env.APP_CPU_MS} ms`,
    `first response ${env.FIRST_RESPONSE_MS / 1000} s`,
    "and the platform's own time and memory limits for one invocation",
  ]
    .filter((limit) => limit !== undefined)
    .join(", ");

const cpuStopOf = (text: string, limitMs: number | null) =>
  /exceeded (its )?CPU|exceededCpu|CPU time limit/iu.test(text)
    ? {
        ...platformStops.cpu(limitMs),
        message: `${platformStops.cpu(limitMs).message} The platform said: ${text}`,
      }
    : undefined;

const RESERVED_RESPONSE_HEADERS = [
  PLATFORM_STOP_HEADER,
  HOST_FAILURE_HEADER,
  BODY_FRAMES_HEADER,
  BODY_LENGTH_HEADER,
];

const platformStopResponse = (
  stop: PlatformStopReport,
  status: number,
  extra: Readonly<Record<string, string>> = {},
) =>
  new Response(JSON.stringify({ error: stop.tag, message: stop.message }), {
    status,
    headers: { "content-type": "application/json", [PLATFORM_STOP_HEADER]: stop.tag, ...extra },
  });

const RESEND_BODY_BYTES = 64 * 1024;
const NOT_STARTED_RETRY_AFTER_SECONDS = 1;

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });

// external: FixedLengthStream errors its readable side when the body runs past or stops short of its length, so the pipe's error is the readable side's error, which the app's copy reads.
const asDeclared = (body: ReadableStream<Uint8Array>, headers: Headers) => {
  const length = headers.get("content-length");
  if (length === null || !/^\d{1,15}$/u.test(length)) return body;
  const { FixedLengthStream } = globalThis as unknown as {
    FixedLengthStream: typeof FixedLengthStreamType;
  };
  const exact = new FixedLengthStream(Number(length));
  void body.pipeTo(exact.writable as unknown as WritableStream<Uint8Array>).catch(() => undefined);
  return exact.readable as unknown as ReadableStream<Uint8Array>;
};

// external: workerd closes a kept-alive connection, without saying so, after answering a request whose body was not read to the end; the host client's next request on that connection is then reset. So every request's body is read to its end before its answer ends.
const drainedRequest = (request: Request) => {
  if (request.body === null) return { request, drain: async () => {} };
  const incoming = request.body.getReader();
  const length = request.headers.get("content-length");
  const declared = length !== null && /^\d{1,15}$/u.test(length) ? Number(length) : undefined;
  let finished = false;
  let seen = 0;
  const read = async () => {
    const chunk = await incoming.read();
    if (chunk.done) finished = true;
    else seen += chunk.value.byteLength;
    return chunk;
  };
  const body = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      const chunk = await read();
      if (declared !== undefined && seen > declared)
        controller.error(
          new Error(`The request's body is longer than its content-length, ${declared}`),
        );
      else if (chunk.done && declared !== undefined && seen < declared)
        controller.error(
          new Error(`The request's body ended at ${seen} of its content-length, ${declared}`),
        );
      else if (chunk.done) controller.close();
      else controller.enqueue(chunk.value);
    },
  });
  return {
    request: new Request(request, { body, duplex: "half" } as RequestInit),
    drain: async () => {
      while (!finished) await read().catch(() => (finished = true));
    },
  };
};

const drainedResponse = (
  response: Response,
  drain: () => Promise<void>,
): Promise<Response> | Response => {
  if (response.status === 101) return response;
  if (response.body === null) return drain().then(() => response);
  const outgoing = response.body.getReader();
  return new Response(
    new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        const chunk = await outgoing.read().catch(async (error: unknown) => {
          await drain();
          throw error;
        });
        if (chunk.done) {
          await drain();
          controller.close();
        } else controller.enqueue(chunk.value);
      },
      cancel: async (reason) => {
        await outgoing.cancel(reason);
        await drain();
      },
    }),
    response,
  );
};

export interface BuildEnvironment extends Environment {
  readonly NPM_REGISTRY: string;
  readonly APPS_PACKAGE: Readonly<Record<string, string>>;
}

export type BuildRoute = (request: Request, env: BuildEnvironment) => Promise<Response>;

export interface PreparedVendorSets {
  readonly supported: ReadonlyArray<ShippedVendorSet>;
  readonly builtInPages: boolean;
  readonly pageMode?: "files" | "surface" | "surface-then-files" | undefined;
  readonly pageVendor?: (() => Promise<PageVendorSet | undefined>) | undefined;
}

const BUILD_DEADLINE_MS = 240_000;

const buildRefused = (message: string): BuildOutcome => ({
  ok: false,
  error: { reason: "BuildFailed", message },
});

const waiting = new Map<string, Array<() => void>>();
// oxlint-disable-next-line executor/no-module-level-mutable-state -- the running build's turn and when it began; a turn held past its deadline and a margin was abandoned by a request that was cancelled, and is taken back; see waiting
let turn: { readonly holder: symbol; readonly since: number } | undefined;
// oxlint-disable-next-line executor/no-module-level-mutable-state -- whose build ran last, so another owner waiting goes next; see waiting
let lastOwner: string | undefined;
// oxlint-disable-next-line executor/no-module-level-mutable-state -- a mark for this isolate in the build log, so the log shows which builds shared a queue; made at the first build, since a Worker may not make random values at load
let isolateMark: string | undefined;

const TURN_TAKEN_BACK_MS = BUILD_DEADLINE_MS + 15_000;

const nextTurn = () => {
  if (turn !== undefined) {
    if (Date.now() - turn.since < TURN_TAKEN_BACK_MS) return;
    console.log(
      `[apps-host build] isolate ${isolateMark} took back a turn held ${Date.now() - turn.since} ms`,
    );
    turn = undefined;
  }
  const owners = [...waiting.keys()];
  const owner = owners.find((waitingOwner) => waitingOwner !== lastOwner) ?? owners[0];
  if (owner === undefined) return;
  const line = waiting.get(owner) ?? [];
  lastOwner = owner;
  const start = line.shift();
  waiting.delete(owner);
  if (line.length > 0) waiting.set(owner, line);
  start?.();
};

const turnEnded = (holder: symbol) => {
  if (turn?.holder !== holder) return;
  turn = undefined;
  nextTurn();
};

const fairTurn = (
  owner: string,
  work: (signal: AbortSignal) => Promise<BuildOutcome>,
): Promise<BuildOutcome> =>
  new Promise<BuildOutcome>((resolve) => {
    isolateMark ??= crypto.randomUUID().slice(0, 8);
    const queuedAt = Date.now();
    const holder = Symbol("build turn");
    const stop = new AbortController();
    let started = false;
    let answered = false;
    const recheck = setInterval(nextTurn, 5_000);
    const answer = (outcome: BuildOutcome) => {
      if (answered) return;
      answered = true;
      clearTimeout(deadline);
      clearInterval(recheck);
      resolve(outcome);
    };
    const deadline = setTimeout(() => {
      const seconds = BUILD_DEADLINE_MS / 1000;
      const message = started
        ? `The build did not finish within ${seconds} seconds of reaching the builder. No new version was activated; deploy again.`
        : `The build waited ${seconds} seconds for the builder, which was building other apps, and did not start. No new version was activated; deploy again.`;
      stop.abort(new Error(message));
      answer(buildRefused(message));
    }, BUILD_DEADLINE_MS);
    const line = waiting.get(owner) ?? [];
    void new Promise<void>((given) => {
      line.push(() => {
        turn = { holder, since: Date.now() };
        given();
      });
      waiting.set(owner, line);
      console.log(
        `[apps-host build] isolate ${isolateMark} queued for owner ${owner}; ${[...waiting.values()].reduce((sum, queued) => sum + queued.length, 0)} waiting${turn === undefined ? "" : ", one running"}`,
      );
      nextTurn();
    }).then(() => {
      clearInterval(recheck);
      if (answered) return turnEnded(holder);
      started = true;
      console.log(
        `[apps-host build] isolate ${isolateMark} started for owner ${owner} after ${Date.now() - queuedAt} ms in the queue`,
      );
      return work(stop.signal)
        .then(answer, (cause: unknown) =>
          answer(buildRefused(cause instanceof Error ? cause.message : String(cause))),
        )
        .finally(() => turnEnded(holder));
    });
  });

export const buildRouteWith =
  (prepared: PreparedVendorSets | undefined): BuildRoute =>
  async (request, env) => {
    const files = (await request.json()) as Record<string, string>;
    const has = async (key: string) =>
      (
        await env.CONTROL.fetch(`https://control.internal${HostPaths.vendor(key)}`, {
          method: "HEAD",
        })
      ).ok;
    const owner = request.headers.get(buildOwnerHeader) ?? "";
    const outcome = await fairTurn(owner, (signal) =>
      buildApp(files, {
        signal,
        registry: env.NPM_REGISTRY,
        apps: env.APPS_PACKAGE,
        vendor:
          prepared === undefined
            ? {
                get: has,
                put: async (key, modules) => {
                  const response = await env.CONTROL.fetch(
                    `https://control.internal${HostPaths.vendor(key)}`,
                    { method: "PUT", body: JSON.stringify(modules) },
                  );
                  if (!response.ok)
                    throw new Error(`The vendor set could not be stored (${response.status})`);
                },
                shipped: env.SHIPPED_VENDOR,
              }
            : { get: has, supported: prepared.supported, shipped: prepared.supported },
        readPageChunk: async (path: string) => {
          const answer = await env.CONTROL.fetch(
            `https://control.internal${HostPaths.pageVendor(path)}`,
          );
          if (!answer.ok)
            throw new Error(
              `${path} is not in the page vendor set this Executor ships (${answer.status})`,
            );
          return answer.text();
        },
        pageVendor: prepared?.pageVendor ?? (() => Promise.resolve(env.PAGE_VENDOR ?? undefined)),
        builtInPages: prepared?.builtInPages ?? true,
        pageMode: prepared?.pageMode ?? env.PAGE_MODE ?? "surface-then-files",
      }),
    );
    console.log(`[apps-host build] answering: ${outcome.ok ? "built" : "failed"}`);
    return json(outcome);
  };

export const buildRoute: BuildRoute = buildRouteWith(undefined);

const routeRequest = async <E extends Environment>(
  request: Request,
  env: E,
  build: ((request: Request, env: E) => Promise<Response>) | undefined,
): Promise<Response> => {
  {
    if (request.headers.get("authorization") !== `Bearer ${env.AUTH}`)
      return new Response(null, { status: 401 });
    const url = new URL(request.url);
    const route = HostPaths.parse(url.pathname);
    if (route === undefined) return new Response(null, { status: 404 });
    switch (route.kind) {
      case "build":
        return build === undefined ? new Response(null, { status: 404 }) : build(request, env);
      case "describe": {
        const { build } = (await request.json()) as { readonly build: string };
        return json(await env.APPS.getByName(route.app).describe(route.app, build));
      }
      case "deploy": {
        const { build, owner } = (await request.json()) as {
          readonly build: string;
          readonly owner: string;
        };
        const object = env.APPS.getByName(route.app);
        if ((env.DEPLOY_REJECTED_FOR_TEST ?? 0) > 0 && (await object.rejectDeployForTest()))
          return new Response(
            JSON.stringify({ error: "The deploy's request was rejected for the test" }),
            { status: 500 },
          );
        const deployed = await object.deploy(route.app, build, owner);
        if ((env.DEPLOY_ANSWER_LOST_FOR_TEST ?? 0) > 0 && (await object.loseDeployAnswerForTest()))
          return new Response("The deploy's answer was lost for the test", { status: 502 });
        return json(deployed);
      }
      case "running":
        return json(await env.APPS.getByName(route.app).running());
      case "records":
        return json(
          await env.APPS.getByName(route.app).records((await request.json()) as RecordsRequest),
        );
      case "changes":
        return env.APPS.getByName(route.app).fetch(
          new Request("https://host.internal/changes", request),
        );
      case "admit": {
        const { address } = (await request.json()) as { readonly address: string };
        return json(await env.APPS.getByName(route.app).admitPublicWrite(address));
      }
      case "deployed": {
        const told: unknown = await request.json().catch(() => null);
        await env.APPS.getByName(route.app).deploymentRecorded(
          typeof told === "object" &&
            told !== null &&
            "build" in told &&
            typeof told.build === "string"
            ? told.build
            : undefined,
        );
        await env.APPS.getByName(route.app).broadcast("deployed");
        return json({ ok: true, value: null });
      }
      case "icon": {
        const { src } = (await request.json()) as { readonly src: string };
        return Response.json(await iconOf(env, src));
      }
      case "start":
        return json({
          ok: true,
          value:
            env.WAKES === undefined
              ? { due: 0, later: 0 }
              : await (async () => {
                  const started = (await request.json()) as {
                    readonly active: ReadonlyArray<string>;
                    readonly restart?: HostRestart;
                  };
                  return env.WAKES!.getByName(WAKE_BOOK).start(started.active, started.restart);
                })(),
        });
      case "touch": {
        await env.APPS.getByName(route.app).touch();
        return json({ ok: true, value: null });
      }
      case "stop": {
        const asked: unknown = await request.json().catch(() => null);
        if (
          typeof asked === "object" &&
          asked !== null &&
          "invocation" in asked &&
          typeof asked.invocation === "string"
        )
          await env.APPS.getByName(route.app).stopCall(asked.invocation);
        return json({ ok: true, value: null });
      }
      case "events": {
        await env.APPS.getByName(route.app).accountEvents();
        return json({ ok: true, value: null });
      }
      case "restart":
        return json(await env.APPS.getByName(route.app).restart());
      case "check": {
        const { setting } = (await request.json()) as { readonly setting: string };
        return json(await env.APPS.getByName(route.app).checkSetting(setting));
      }
      case "profile": {
        const { account } = (await request.json()) as { readonly account: AccountRef };
        return json(await env.APPS.getByName(route.app).readProfile(account));
      }
      case "check-credential": {
        const { account, credential } = (await request.json()) as {
          readonly account: AccountRef;
          readonly credential: AccountCredential;
        };
        return json(await env.APPS.getByName(route.app).checkCredential(account, credential));
      }
      case "remove":
        return json(await env.APPS.getByName(route.app).remove());
      case "app": {
        const target = new URL(route.rest + url.search, "https://app.internal");
        const headers = new Headers(request.headers);
        headers.delete("authorization");
        const appAuthorization = headers.get(APP_AUTHORIZATION_HEADER);
        headers.delete(APP_AUTHORIZATION_HEADER);
        if (appAuthorization !== null) headers.set("authorization", appAuthorization);
        const context = parseJson<CallContext>(headers.get(CALL_HEADER));
        const length = headers.get("content-length");
        const small =
          context?.kind !== "tool" &&
          headers.get("transfer-encoding") === null &&
          length !== null &&
          /^\d{1,15}$/u.test(length) &&
          Number(length) <= RESEND_BODY_BYTES;
        const [streamed, spare] =
          request.body !== null && small ? request.body.tee() : [request.body, null];
        const kept =
          spare === null
            ? Promise.resolve(undefined)
            : new Response(spare).arrayBuffer().catch(() => undefined);
        const resendable = context?.kind !== "tool" && (request.body === null || small);
        const send = async (resent: boolean): Promise<Response> => {
          const body = resent ? await kept : streamed;
          if (resent && request.body !== null && body === undefined)
            return platformStopResponse(
              platformStops.notStarted("its body could not be held to send it again"),
              503,
              { "retry-after": String(NOT_STARTED_RETRY_AFTER_SECONDS) },
            );
          const forwarded = new Request(target, {
            method: request.method,
            headers,
            redirect: request.redirect,
            signal: request.signal,
            ...(body === null || body === undefined
              ? {}
              : body instanceof ArrayBuffer
                ? { body }
                : { body, duplex: "half" }),
          } as RequestInit);
          const began = Date.now();
          return env.APPS.getByName(route.app)
            .fetch(forwarded)
            .catch(async (error: unknown) => {
              const text = describeError(error);
              const stop =
                cpuStopOf(text, env.APP_CPU_MS ?? null) ??
                platformStops.platform(
                  Math.round((Date.now() - began) / 1000),
                  limitsOf(env),
                  text,
                );
              const invocation = context?.invocation;
              const begun =
                invocation === undefined
                  ? true
                  : await env.APPS.getByName(route.app)
                      .closeCall(invocation, stop)
                      .catch(() => true);
              if (begun) return platformStopResponse(stop, 500);
              if (resendable && !resent) return send(true);
              return platformStopResponse(platformStops.notStarted(text), 503, {
                "retry-after": String(NOT_STARTED_RETRY_AFTER_SECONDS),
              });
            });
        };
        return send(false);
      }
    }
  }
};

export const hostFetch = <E extends Environment>(
  build: ((request: Request, env: E) => Promise<Response>) | undefined,
) => ({
  async fetch(incoming: Request, env: E): Promise<Response> {
    requireMachineBindings(env);
    const { request, drain } = drainedRequest(incoming);
    const response = await routeRequest(request, env, build).catch((error: unknown) =>
      json({ error: describeError(error) }, 500),
    );
    return drainedResponse(response, drain);
  },
});

export default hostFetch(buildRoute);
