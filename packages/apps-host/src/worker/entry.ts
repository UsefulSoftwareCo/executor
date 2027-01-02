import type { PageVendorSet } from "./page-built-in.ts";
import { APPROVAL_LIFETIME_MS } from "../contracts/approval-lifetime.ts";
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
  Fetcher,
  FixedLengthStream as FixedLengthStreamType,
  WebSocketPair as WebSocketPairType,
  WorkerLoader,
  WorkerStub,
} from "@cloudflare/workers-types";
import {
  CALL_HEADER,
  CONTRACT_VERSION,
  EVENTS_PER_ANSWER,
  EVENT_RETENTION_MS,
  IDENTITY_HEADER,
  type CallContext,
  type CallerIdentity,
  type AppDescription,
  type AppEnv,
  type AppInvocation,
  type AppSql,
  type CallReport,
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
  type TelemetryBatch,
} from "../../../apps-next/src/contract.ts";
import {
  APP_DATABASE_FACET,
  AppDatabase,
  type Invocation as OpenInvocation,
  openInvocation,
} from "./app-database.ts";
import {
  ACCOUNT_LINE_HEADER,
  accountLineHeader,
  CapabilityPaths,
  type GivenBack,
  type RemovalAnswer,
  type RemovalStep,
} from "../contracts/capability-paths.ts";
import { hostProcess } from "./local-process.ts";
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
  NOT_RUN_HEADER,
  PlatformStopped,
  platformStopFrame,
  platformStops,
  type PlatformStopReport,
  buildOwnerHeader,
  leanBuildHeader,
  HostPaths,
  type BuildOutcome,
  type RecordsHealth,
  type RecordsRequest,
  type PreparedBuild,
  type AppRemoval,
  type RunningBuild,
  type StoredBuild,
  PINS_HEADER,
  type CallPins,
} from "../contracts/host-api.ts";
import {
  appRemovedMessage,
  databaseAheadMessage,
  describing,
  noAnswerWithin,
  stoppedDeploy,
  unfinishedBuild,
} from "../contracts/deploy-texts.ts";
import { addressAccess, privateAddressRefusal, refusedAddresses } from "./address-access.ts";
import { withBoundedChallenge } from "@executor-js/utils/challenge-header";
import {
  isNamedOwner,
  parseNamedOrganizations,
  type NamedOrganizations,
} from "@executor-js/sdk/named-organizations";
import { defaultAppWorkerIdleSeconds, defaultAppWorkerLimit } from "@executor-js/sdk/app-workers";
import { Effect, Schedule, Semaphore } from "effect";
import { memoryPublicRateLimit, type Admission } from "../node/rate-limit.ts";
import {
  accountCallLimits,
  accountHookLimits,
  appLoadLimit,
  cloudPublicRateLimits,
  suspendedHostRecheck,
} from "../contracts/limits.ts";
import { BoundedLine } from "./bounded-line.ts";
import { buildApp, type ShippedVendorSet } from "./build.ts";
import { checkedAgainAt, nextAlarm, stillWaiting } from "./next-alarm.ts";
import { removalIsLate, removalRetryMs } from "./removal-pace.ts";
import { checkReport } from "./report.ts";
import {
  type Invocation,
  type InvocationKind,
  type InvocationOutcome,
  type InvocationStart,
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
  readonly PROCESSES?: Fetcher;
  readonly PAGE_VENDOR?: PageVendorSet | null | undefined;
  readonly PAGE_MODE?: "files" | "surface" | "surface-then-files" | undefined;
  readonly SHIPPED_VENDOR?: ReadonlyArray<ShippedVendorSet>;
  readonly WAKE_LIMIT_PER_HOUR: number;
  readonly WAKE_SPACING_MS: number;
  readonly STARTS_AT_ONCE: number;
  readonly APP_WORKERS?: number | null;
  readonly APP_WORKER_IDLE_SECONDS?: number | null;
  readonly APP_CPU_MS?: number;
  readonly APP_FILE_WRITE_BYTES?: number;
  readonly APP_FILE_APP_BYTES?: number;
  readonly FIRST_RESPONSE_MS: number;
  readonly DATABASE_BYTES_LIMIT: number;
  readonly RECORDS_BYTES_LIMIT?: number;
  readonly MEASURES_USAGE?: boolean;
  readonly FIRST_RESPONSE_CEILING_MS: number;
  readonly PUBLIC_FETCH: Fetcher;
  readonly APPS_PRIVATE_FETCH?: boolean;
  readonly APPS_PRIVATE_ORIGINS?: ReadonlyArray<string>;
  readonly EXECUTOR_APPS_PLATFORM_ORGANIZATIONS?: string;
}

interface StartOf {
  readonly start: InvocationStart;
  readonly startMs: number | null;
}

const startOf = (admitted: Admitted): StartOf =>
  admitted.fresh ? { start: "cold", startMs: admitted.startMs } : { start: "warm", startMs: null };

interface StartGateStub {
  acquire(): Promise<string>;
  release(lease: string): Promise<void>;
  keep(app: string, note: KeepNote): Promise<void>;
  forget(app: string): Promise<void>;
}

const START_GATE = "starts";

interface KeepNote {
  readonly order: number;
  readonly busy: boolean;
}

interface Kept extends KeepNote {
  readonly letGo: () => void;
  readonly timer: ReturnType<typeof setTimeout> | undefined;
}

// external: a longer setTimeout fires at once.
const LONGEST_TIMEOUT_MS = 2 ** 31 - 1;
// external: an app host object that workerd resets never says that its app is idle, so the gate asks a busy one again after this time.
const BUSY_HOLD_MS = 60_000;
const START_LEASE_MS = 60_000;

interface Admitted {
  readonly fresh: boolean;
  readonly startedAt: number | null;
  readonly startMs: number | null;
}

const WARM: Admitted = { fresh: false, startedAt: null, startMs: null };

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
  fetch(request: Request): Promise<Response>;
  remove(app: string): Promise<Result<AppRemoval>>;
  giveBack(app: string): Promise<Result<GivenBack>>;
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
  accountCall<A>(app: string, call: AccountCall): Promise<Result<A>>;
  tokenContext(invocation: string | null, account: AccountRef): Promise<TokenContext>;
  ingest(batch: TelemetryBatch): Promise<void>;
  appUsage(usage: ReadonlyArray<AppUsage>): Promise<void>;
  records(request: RecordsRequest): Promise<Result<unknown>>;
  broadcast(event: "change" | "deployed"): Promise<void>;
  deploymentRecorded(build: string | undefined): Promise<void>;
  noteRestart(restart: HostRestart): Promise<void>;
  closeCall(invocation: string, stop: PlatformStopReport): Promise<boolean>;
  filesBegin(kind: FilesChange): Promise<FilesBegun>;
  filesEnd(begun: FilesBegun, change: number | null): Promise<void>;
}

const SIZE_CHANGE_HEADER = "x-apps-files-size-change";

const ACTIVE = "active-build";
const REMOVING = "removing";
interface Removal {
  readonly app: string | null;
  readonly step?: "asked" | "cleaning";
  readonly failures: number;
  readonly since?: number;
  readonly told?: boolean;
  readonly restorePoint?: string;
  readonly keep?: true;
}
const REMOVAL_ANSWER_MS = 20_000;
const REMOVAL_EVENTS_MS = 100;
const REMOVAL_BEGIN_MS = 60_000;
const REMOVAL_TURN_MS = 300_000;
const REMOVAL_SPARE_MS = 180_000;
const WAKE_WINDOW = "wake-window";
const WAKE_HELD = "wake-held-until";
const HOUR_MS = 60 * 60_000;

// external: vendor bundles are immutable and named by their content, so every app in this
// isolate may share the few it needs instead of fetching and parsing them again per cold start.
// Bounded by count and by the bundles' JSON size, so a few large sets cannot crowd a 128 MB isolate.
const VENDOR_CACHE_ENTRIES = 8;
const VENDOR_CACHE_BYTES = 32 * 1024 * 1024;
const vendorBundles = new Map<
  string,
  { readonly files: Readonly<Record<string, string>>; readonly bytes: number }
>();
const ADMISSION_KEEP_MS = 60 * 60_000;
const AWAITING_RECORD = "deploy-awaiting-record";
const AWAITING_RECORD_MS = 10 * 60_000;
const EVENTS_HELD = "events-held-for-record";
const DEPLOYING = "deploying";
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

const appRemoved = failure("AppRemoved", appRemovedMessage);

const describeError = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error);
  return error.cause === undefined ? error.message : `${error.message}: ${String(error.cause)}`;
};

const askControl = <A>(
  control: Fetcher,
  pathname: string,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): Promise<Result<A>> =>
  control
    .fetch(`https://control.internal${pathname}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    .then(
      async (response) =>
        response.ok
          ? ((await response.json()) as Result<A>)
          : failure("Unavailable", `The host could not answer (${response.status}).`),
      (error: unknown) => failure("Unavailable", describeError(error)),
    );

interface TokenContext {
  readonly hostCaller: string | null;
  readonly pins: CallPins | null;
  readonly hostCall: string;
  readonly delivering: string | null;
  readonly checking: boolean;
}

type AccountCall =
  | {
      readonly operation: "token";
      readonly account: AccountRef;
      readonly caller: string | null;
      readonly invocation: string | null;
    }
  | { readonly operation: "owners"; readonly name: string }
  | { readonly operation: "list"; readonly name: string; readonly owner: AccountRef["owner"] }
  | { readonly operation: "rejected"; readonly account: AccountRef; readonly token: string };

export class Capabilities extends WorkerEntrypoint<Environment> {
  #app(): string {
    const props = (this.ctx as unknown as { readonly props: { readonly app: string } }).props;
    return props.app;
  }
  #control<A>(pathname: string, body: unknown): Promise<Result<A>> {
    return askControl(this.env.CONTROL, pathname, body);
  }
  get process() {
    return (
      this.env.PROCESSES &&
      hostProcess(this.env.PROCESSES, (task) => this.ctx.waitUntil(task), this.#app())
    );
  }
  get accounts(): HostAccounts {
    const app = this.#app();
    const host = this.env.APPS.getByName(app);
    return {
      token: (account, use) =>
        host.accountCall(app, {
          operation: "token",
          account,
          caller: use.caller,
          invocation: typeof use.invocation === "string" ? use.invocation : null,
        }),
      owners: (name) => host.accountCall(app, { operation: "owners", name }),
      list: (name, owner) => host.accountCall(app, { operation: "list", name, owner }),
      rejected: (account, token) =>
        host.accountCall(app, { operation: "rejected", account, token }),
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

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 20;

const refusal = (url: URL, reason: string) =>
  new NetworkRefused(`Executor refused this request to ${url.host}: ${reason}`);

export class AppOutbound extends WorkerEntrypoint<Environment> {
  async fetch(request: Request): Promise<Response> {
    return withBoundedChallenge(await this.#answered(request));
  }

  async #answered(request: Request): Promise<Response> {
    let current = request;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const url = new URL(current.url);
      if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol))
        throw refusal(url, "apps may only reach http, https, ws and wss addresses.");
      const access = addressAccess(this.env, url);
      if (access === "refused") throw refusal(url, privateAddressRefusal(this.env, url));
      if (access === "open") return fetch(current);
      const sending = new Request(current, { redirect: "manual" });
      // external: global fetch reaches private addresses, so a listed origin goes out one hop at a
      // time with redirect: "manual" and every Location comes back through this loop's check.
      const response: Response =
        access === "listed"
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
      const access = addressAccess(env, url);
      if (access === "refused") return { ok: false, reason: "its address is a private one" };
      const sending = new Request(url, { redirect: "manual", signal });
      const response: Response =
        access === "listed" || access === "open"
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
  readonly AppTail: (options: { readonly props: { readonly app: string } }) => Fetcher;
  readonly AppDatabase: ReturnType<WorkerStub["getDurableObjectClass"]>;
};

export { AppDatabase };

const TAIL_WAIT_MS = 2 * 60_000;
const TAIL_MATCH_SLACK_MS = 1_000;
const TAILS_AWAITED = 200;

export interface AppUsage {
  readonly at: number | null;
  readonly rpc: string | null;
  readonly outcome: string;
  readonly cpuMs: number;
  readonly wallMs: number;
  readonly exception: string | null;
}

interface TailEvent {
  readonly eventTimestamp?: number | null;
  readonly outcome?: string;
  readonly cpuTime?: number;
  readonly wallTime?: number;
  readonly exceptions?: ReadonlyArray<{ readonly name?: string; readonly message?: string }>;
  readonly event?: { readonly rpcMethod?: string } | null;
}

export class AppTail extends WorkerEntrypoint<Environment> {
  async tail(events: ReadonlyArray<TailEvent>): Promise<void> {
    const app = (this.ctx as unknown as { readonly props: { readonly app: string } }).props.app;
    const usage = events.map((event): AppUsage => {
      const exception = event.exceptions?.[0];
      return {
        at: event.eventTimestamp ?? null,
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
    if (usage.length > 0) await this.env.APPS.getByName(app).appUsage(usage);
  }
}

interface Unanswered {
  readonly times: number;
  readonly until: number;
}

const DRAIN_MS = 5_000;
const RECHECK_MS = 1_000;
const START_RETRY_FIRST_MS = 5_000;
const START_RETRY_CEILING_MS = 120_000;
const STARTS_UNANSWERED = "starts-unanswered";
const ARM_RETRY_FIRST_MS = 1_000;
const ARM_RETRY_CEILING_MS = 30_000;
const WAKE_FAILURES = "wake-failures";
const WAKE_RETRY_CEILING_MS = 300_000;

const EVENTS_MS = 5_000;
const CLEANUP_MS = 10_000;
const EVENTS_RETRY_MS = 15_000;
const CLEANUP_RETRY_MS = 30_000;
const CLEANUP_RETRY_AT = "database-cleanup-retry-at";
// external: the app's wake() runs due work for up to 25 s, then stops what it started for up to 20 s, then reports.
const WAKE_MS = 60_000;
const INTERNAL_CALL_MS = 15_000;
const RUN_CONTROL_MS = 30_000;
const DESCRIBE_MS = 15_000;
const MIGRATE_MS = 60_000;
const REPORT_AFTER_RETURN_MS = 5_000;
const REPORT_AFTER_BODY_MS = 30_000;
const UNREPORTED_WAKE_MS = 5_000;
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

class CallStopped extends Error {
  override readonly name = "CallStopped";
}

const STOPPED_GRACE_MS = 5_000;
const PRUNE_BUDGET = 200;
const CLEAN_UP_PAUSE_MS = 500;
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
  readonly pins: CallPins | null;
  cutBody?: ((reason: string) => void) | undefined;
}

interface Active {
  readonly app: string;
  readonly build: string;
  readonly description?: AppDescription;
}

interface Live {
  readonly invocation: OpenInvocation;
  readonly cut: Promise<string>;
  readonly cutOff: (reason: string) => void;
}

interface CallOptions {
  readonly ms: number;
  readonly failed?: boolean | undefined;
  readonly starts: boolean;
  readonly from?: "call" | "wake" | undefined;
  readonly forward?: boolean | undefined;
  readonly admit?: boolean | undefined;
  readonly tail?: { readonly id: string; readonly rpc: string } | undefined;
}

interface Called<A> {
  readonly value: A;
  readonly report: CallReport | undefined;
  readonly started: StartOf;
}

type Woken = { readonly report: CallReport } | { readonly error: string };

const earliest = (a: number | null, b: number | null) =>
  a === null ? b : b === null ? a : Math.min(a, b);

class BuildNeedsRebuild extends Error {
  override readonly name = "BuildNeedsRebuild";
  constructor(build: string, version: number | undefined) {
    super(
      `Build ${build} was made for version ${version ?? 1} of the app contract, and this app host runs version ${CONTRACT_VERSION}, in which each call runs in a stateless Worker over a database the host keeps. Deploy the app again to build it for this host.`,
    );
  }
}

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
const DELIVERY_CHECK_MS = HOOK_MS + DELIVERY_SLACK_MS;

const within = <A>(ms: number, what: string, promise: Promise<A>): Promise<A> =>
  new Promise<A>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(noAnswerWithin(what, ms))), ms);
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
  #activeCache: Active | undefined;
  #activeKnown = false;
  #activeGeneration = 0;
  #stubs = new Map<string, WorkerStub>();
  #open = 0;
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
  #deployQueue: Promise<void> = Promise.resolve();
  #generation = 0;
  #store: Records | undefined;
  #unsavedFailures: RecordWriteFailures | undefined;
  #calls = new Set<OpenCall>();
  #hostCalls = new Map<string, string>();
  readonly #accountCalls = new BoundedLine(accountCallLimits);
  readonly #stopping = new Map<string, AbortController>();
  readonly #live = new Set<Live>();
  #stoppedBecause: string | undefined;
  #started: string | undefined;
  // external: counted on from the clock, so a later object of the same app outranks the notes of the one before it.
  #keeps = Date.now();
  #kept: "busy" | "idle" | undefined;
  readonly #pulls = new Map<string, number>();
  #admitting: { readonly build: string; readonly done: Promise<Admitted> } | undefined;
  #wakes: Promise<unknown> = Promise.resolve();
  #waking = false;
  #reportedDuringWake: number | null = null;
  #forwarding: Promise<unknown> = Promise.resolve();
  #handedThrough = 0;

  #records(): Records {
    this.#store ??= new Records(this.ctx.storage, {
      maxBytes: this.env.RECORDS_BYTES_LIMIT,
      measuresUsage: this.env.MEASURES_USAGE === true,
    });
    return this.#store;
  }

  #keep(write: (records: Records) => void) {
    try {
      const records = this.#records();
      write(records);
      this.#cleanUpWhileCallsAreOpen(records);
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
              message: databaseAheadMessage(ahead.applied),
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

  async #cleanUpWhileFull(active: Active) {
    let failed = false;
    const hold = this.#hold;
    const generation = this.#generation;
    const superseded = () => this.#hold !== hold || this.#generation !== generation;
    try {
      await this.#call(active, "cleanup()", (entry, db) => entry.cleanup(db), {
        ms: CLEANUP_MS,
        starts: false,
      });
      if (superseded()) return;
      const still = this.ctx.storage.kv.get<DatabaseFull>(DATABASE_FULL);
      if (still !== undefined) {
        const first = still.cleanedAt === undefined;
        const cleaned: DatabaseFull = {
          ...still,
          bytes: (await this.#databaseBytes()) ?? still.bytes,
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

  async #databaseBytes(): Promise<number | null> {
    return this.#database()
      .databaseSize()
      .then(
        (bytes) => bytes,
        () => null,
      );
  }

  async #measureDatabase(build: string) {
    const bytes = await this.#databaseBytes();
    if (bytes === null) return;
    const limit = this.#databaseLimit();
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
  }

  #lastFullRecheck = 0;

  #awaitingTails: Array<{
    readonly id: string;
    readonly rpc: string;
    readonly startedAt: number;
    readonly endedAt: number;
  }> = [];

  // external: a tail event of a Worker Loader worker names the RPC method it ran and when, and carries no request of the host's, so a call is known by its method and its time alone.
  #callOf(event: AppUsage): string | null {
    if (event.rpc === null || event.at === null) return null;
    const at = event.at;
    const fits = this.#awaitingTails.filter(
      (call) =>
        call.rpc === event.rpc &&
        call.startedAt - TAIL_MATCH_SLACK_MS <= at &&
        at <= call.endedAt + TAIL_MATCH_SLACK_MS,
    );
    if (fits.length !== 1) return null;
    this.#awaitingTails = this.#awaitingTails.filter((call) => call !== fits[0]);
    return fits[0]!.id;
  }

  #awaitTail(id: string, rpc: string, startedAt: number) {
    if (this.env.MEASURES_USAGE !== true) return;
    this.#awaitingTails.push({ id, rpc, startedAt, endedAt: Date.now() });
    if (this.#awaitingTails.length > TAILS_AWAITED) this.#awaitingTails.shift();
  }

  async appUsage(usage: ReadonlyArray<AppUsage>): Promise<void> {
    let unmatched = 0;
    const now = Date.now();
    this.#awaitingTails = this.#awaitingTails.filter((call) => now - call.endedAt < TAIL_WAIT_MS);
    for (const each of usage) {
      if (each.outcome === "unknown" || each.cpuMs > each.wallMs) {
        unmatched += 1;
        continue;
      }
      this.#records().countUsage(each.at ?? now, each.cpuMs, each.wallMs);
      const invocation = this.#callOf(each);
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
        `${unmatched} of ${usage.length} tail events of the app matched no recorded call (calls of the same method at the same time, a call whose row was not written, or figures that cannot be true), so their CPU and wall time were dropped.`,
      );
  }

  #noteStatus(status: AppStatus, build: string, starts: boolean) {
    if (!starts) return;
    this.#noteStart(status.failure, build);
    const parkedRuns = status.parked.reduce((total, parked) => total + parked.runs, 0);
    if ((this.ctx.storage.kv.get<number>(PARKED) ?? 0) !== parkedRuns)
      this.ctx.storage.kv.put(PARKED, parkedRuns);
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

  #forwardEvents(active: Active, events: ReadonlyArray<EmittedEvent> | undefined): Promise<void> {
    const forwarded = this.#forwarding.then(() => this.#forwardOnce(active, events));
    this.#forwarding = forwarded.catch(() => undefined);
    return forwarded;
  }

  async #forwardOnce(active: Active, all: ReadonlyArray<EmittedEvent> | undefined): Promise<void> {
    const events = (all ?? []).filter((event) => event.seq > this.#handedThrough);
    if (events.length === 0) {
      this.ctx.storage.kv.delete(EVENTS_RETRY);
      return;
    }
    const { app, build } = active;
    if (this.#awaitingRecord(build)) {
      this.ctx.storage.kv.put(EVENTS_HELD, true);
      this.ctx.storage.kv.delete(EVENTS_RETRY);
      return;
    }
    this.ctx.storage.kv.delete(EVENTS_HELD);
    this.ctx.storage.kv.delete(EVENTS_RETRY);
    let unanswered = "";
    const answer = await within(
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
    const through = Math.max(...events.map((event) => event.seq));
    const taken = await this.#call(
      active,
      "eventsTaken()",
      (entry, db) => entry.eventsTaken(through, db),
      { ms: EVENTS_MS, starts: false, forward: false },
    ).then(
      (called) => called,
      () => undefined,
    );
    if (taken === undefined) {
      this.#eventsNotHandedOver(
        events,
        build,
        "the app did not let go of the events it handed over",
      );
      return;
    }
    this.#handedThrough = Math.max(this.#handedThrough, through);
    this.ctx.storage.kv.delete(EVENTS_FAILURES);
    if ((taken.report?.events ?? []).some((event) => event.seq > through)) this.#retryEvents(0);
  }

  #eventsNotHandedOver(events: ReadonlyArray<EmittedEvent>, build: string, why: string) {
    const failures = (this.ctx.storage.kv.get<number>(EVENTS_FAILURES) ?? 0) + 1;
    this.ctx.storage.kv.put(EVENTS_FAILURES, failures);
    const delay = Math.min(EVENTS_RETRY_CEILING_MS, EVENTS_RETRY_MS * 2 ** (failures - 1));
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

  #noteDropped(dropped: CallReport["eventsDropped"], build: string) {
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

  #cleanUpDue = false;
  #cleanUpFollows = false;
  #bytesAfterCleanUp: number | undefined;

  #cleanUpWhileCallsAreOpen(records: Records) {
    if (this.#cleanUpDue || !records.crowded) return;
    this.#cleanUpDue = true;
    this.#recheckSoon();
  }

  #cleanUpRecords(records: Records) {
    const before = records.bytes;
    const grown = before - (this.#bytesAfterCleanUp ?? before);
    const { more } = records.prune(PRUNE_BUDGET);
    this.#bytesAfterCleanUp = records.bytes;
    const keepsUp = grown * 2 < before - records.bytes;
    this.#cleanUpFollows = more;
    if (more) this.#recheckSoon(this.#open > 0 && keepsUp ? CLEAN_UP_PAUSE_MS : 0);
  }

  async ingest(batch: TelemetryBatch): Promise<void> {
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
    if (stored.contractVersion !== CONTRACT_VERSION)
      throw new BuildNeedsRebuild(build, stored.contractVersion);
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
      EXECUTOR_APP_BUILD: build,
      EXECUTOR_APP_URL: stored.url,
      EXECUTOR_CONTRACT_VERSION: CONTRACT_VERSION,
    };
    return appCode({
      stored,
      shared,
      env,
      globalOutbound: this.#exports().AppOutbound({ props: { app } }),
      tail:
        this.env.MEASURES_USAGE === true ? this.#exports().AppTail({ props: { app } }) : undefined,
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

  // external: workerd drops an object about 10 s after its last call, and the app's Worker with it, unless a call it made is still open; the start gate leaves this one open for as long as the app may stay loaded.
  #keepLoaded() {
    if (this.env.LOADER_NAMED || this.#removed) return;
    const gate = this.env.STARTS?.getByName(START_GATE);
    const app = this.ctx.id.name;
    if (gate === undefined || app === undefined) return;
    const busy = this.#inUse();
    if (busy && this.#kept === "busy") return;
    this.#keeps += 1;
    if (this.#stubs.size === 0) {
      if (busy || this.#kept === undefined) return;
      this.#kept = undefined;
      this.ctx.waitUntil(gate.forget(app).catch(() => undefined));
      return;
    }
    const order = this.#keeps;
    this.#kept = busy ? "busy" : "idle";
    this.ctx.waitUntil(
      gate.keep(app, { order, busy }).then(
        () => this.#keptUntilNow(order),
        () => undefined,
      ),
    );
  }

  // external: reading an app's records keeps this object but is no call to the app, so the app's Worker is let go here too; one that left a transaction's command unanswered cannot be unloaded, and loading it again would only add a second copy.
  #keptUntilNow(order: number) {
    if (this.#keeps !== order) return;
    this.#kept = undefined;
    if (this.#inUse()) return this.#keepLoaded();
    for (const held of this.#stubs.keys())
      if (!this.#pulls.has(held.slice(held.lastIndexOf(":") + 1))) this.#stubs.delete(held);
    if (this.#started !== undefined && !this.#pulls.has(this.#started)) this.#started = undefined;
  }

  #pulling(build: string) {
    this.#pulls.set(build, (this.#pulls.get(build) ?? 0) + 1);
    return () => {
      const others = (this.#pulls.get(build) ?? 1) - 1;
      if (others === 0) this.#pulls.delete(build);
      else this.#pulls.set(build, others);
    };
  }

  async #dropUnlessActive(build: string) {
    if (this.env.LOADER_NAMED || (await this.#active())?.build === build) return;
    for (const held of this.#stubs.keys()) if (held.endsWith(`:${build}`)) this.#stubs.delete(held);
    if (this.#started === build) this.#started = undefined;
  }

  #inUse() {
    return (
      this.#open > 0 ||
      this.#live.size > 0 ||
      this.#admitting !== undefined ||
      this.#hold !== undefined
    );
  }

  #permit(): Promise<() => Promise<void>> {
    const gate = this.env.STARTS?.getByName(START_GATE);
    if (gate === undefined) return Promise.resolve(() => Promise.resolve());
    return gate.acquire().then((lease) => () => gate.release(lease).catch(() => undefined));
  }

  async #admit(app: string, build: string): Promise<Admitted> {
    if (this.#started === build) return WARM;
    const pending = this.#admitting;
    if (pending !== undefined && pending.build === build) {
      await pending.done;
      return WARM;
    }
    const done = this.#admitOnce(app, build);
    this.#admitting = { build, done };
    try {
      return await done;
    } finally {
      if (this.#admitting?.done === done) this.#admitting = undefined;
    }
  }

  // external: Worker Loader reads and loads an app's code on its first call, so the first call of a build in this object is the app's start, and few apps start at once.
  async #admitOnce(app: string, build: string): Promise<Admitted> {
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
    const startedAt = Date.now();
    try {
      const entry = await this.#entry(app, build);
      await within(appLoadLimit.ms, "Loading the app", entry.build());
    } catch (error) {
      await release();
      throw error;
    }
    this.#started = build;
    this.#keepLoaded();
    this.ctx.waitUntil(release());
    return { fresh: true, startedAt, startMs: Date.now() - startedAt };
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
    this.#invocation({
      start: "cold",
      startMs,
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
      errorTag: null,
      errorMessage: null,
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

  #stop(reason: string) {
    this.#stoppedBecause = reason;
    for (const call of this.#calls) {
      call.cutOff = true;
      call.cutBody?.(reason);
    }
    for (const stopping of this.#stopping.values()) stopping.abort(new Error(reason));
    for (const live of this.#live) live.cutOff(reason);
  }

  async noteRestart(restart: HostRestart): Promise<void> {
    if (this.#gone()) return;
    this.#forgetActive();
    this.#closeOrphanedCalls();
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
      outcome: "ok",
      statusCode: null,
      errorTag: null,
      errorMessage: `The app host's process exited (${exit}) and was restarted. Calls open in the app at that moment were cut off and are recorded as such; the app's stored work and its next wake are kept.`,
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

  #orphansClosed = false;
  readonly #bornAt = Date.now();

  // external: a call into the app lives in the app host object that took it, so a call still marked running from before this object began was cut off when the object it ran in went away.
  #closeOrphanedCalls() {
    if (this.#orphansClosed) return;
    this.#orphansClosed = true;
    const stop = platformStops.restarted();
    this.#keep((records) => records.closeRunning(stop.tag, stop.message, Date.now(), this.#bornAt));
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

  #database(): AppSql {
    return this.ctx.facets.get(APP_DATABASE_FACET, () => ({
      class: this.#exports().AppDatabase,
    })) as unknown as AppSql;
  }

  async #entry(app: string, build: string): Promise<AppEntrypoint> {
    return (await this.#worker(app, build)).getEntrypoint() as unknown as AppEntrypoint;
  }

  #openInvocation(build: string): Live {
    const invocation = openInvocation(this.#database(), {
      onWorkQueued: () => this.#workQueued(),
      onPull: this.env.LOADER_NAMED ? undefined : () => this.#pulling(build),
    });
    let cutOff: (reason: string) => void = () => {};
    const cut = new Promise<string>((resolve) => {
      cutOff = (reason) => {
        invocation.stop();
        invocation.end(reason);
        resolve(reason);
      };
    });
    const live: Live = { invocation, cut, cutOff };
    this.#live.add(live);
    this.#keepLoaded();
    return live;
  }

  async #call<A>(
    active: { readonly app: string; readonly build: string },
    what: string,
    run: (entry: AppEntrypoint, db: AppInvocation) => Promise<A>,
    options: CallOptions,
  ): Promise<Called<A>> {
    const admitted = options.admit === false ? WARM : await this.#admit(active.app, active.build);
    return this.#held(admitted, active.build, async () => {
      const entry = await this.#entry(active.app, active.build);
      const live = this.#openInvocation(active.build);
      const startedAt = Date.now();
      const running = run(entry, live.invocation.bridge as unknown as AppInvocation);
      const stopped = live.cut.then(async (reason) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          running.catch(() => undefined),
          new Promise((resolve) => {
            timer = setTimeout(resolve, STOPPED_GRACE_MS);
          }),
        ]).finally(() => clearTimeout(timer));
        throw new CallStopped(`${what} was stopped: ${reason}`);
      });
      stopped.catch(() => undefined);
      try {
        const value = await Promise.race([within(options.ms, what, running), stopped]);
        const report = await this.#settle(live, active, what, options, REPORT_AFTER_RETURN_MS);
        return { value, report, started: startOf(admitted) };
      } catch (error) {
        live.invocation.abortTransactions(`${what} failed with this transaction open`);
        this.ctx.waitUntil(
          this.#settle(live, active, what, { ...options, failed: true }, REPORT_AFTER_RETURN_MS),
        );
        throw error;
      } finally {
        if (options.tail !== undefined)
          this.#awaitTail(options.tail.id, options.tail.rpc, startedAt);
      }
    });
  }

  async #settle(
    live: Live,
    active: { readonly app: string; readonly build: string },
    what: string,
    options: Pick<CallOptions, "starts" | "from" | "forward" | "failed">,
    waitMs: number,
  ): Promise<CallReport | undefined> {
    let report: CallReport | undefined;
    try {
      const reported = await Promise.race([
        live.invocation.reportWithin(waitMs),
        live.cut.then(() => undefined),
      ]);
      if (reported === undefined) {
        if ((options.from ?? "call") === "call") this.#unreported();
        return undefined;
      }
      report = await this.#take(reported, active, what, options);
    } finally {
      live.invocation.end(`${what} ended`);
      this.#live.delete(live);
      if (!this.#inUse()) this.#keepLoaded();
    }
    if (report !== undefined && options.forward !== false)
      await this.#forwardEvents(active, report.events);
    return report;
  }

  async #take(
    raw: unknown,
    active: { readonly app: string; readonly build: string },
    what: string,
    options: Pick<CallOptions, "starts" | "from" | "failed">,
  ): Promise<CallReport | undefined> {
    const checked = checkReport(raw);
    if (!checked.ok) {
      this.#invocation({
        id: crypto.randomUUID(),
        kind: "internal",
        name: "report refused",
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
        errorTag: "InvalidReport",
        errorMessage: `The app's report at the end of ${what} was refused, so nothing it said was kept: ${checked.problem}. The app host runs wake() soon to read the app's stored work again.`,
        bytesOut: null,
      });
      if ((options.from ?? "call") === "call") this.#unreported();
      return undefined;
    }
    const report = checked.value;
    this.#ingest(report.batch, active.build);
    this.#noteDropped(report.eventsDropped, active.build);
    this.#noteStatus(report.status, active.build, options.starts);
    if (report.pagesChanged) this.ctx.waitUntil(this.broadcast("change"));
    const before = this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null;
    if (options.from === "wake") {
      if (options.failed !== true)
        this.#putWake(earliest(report.nextWakeAt, this.#reportedDuringWake));
    } else this.#wakeBy(report.nextWakeAt);
    await this.#measureDatabase(active.build);
    if ((this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null) !== before) await this.#rearm();
    return report;
  }

  #unreported() {
    this.#wakeBy(Date.now() + UNREPORTED_WAKE_MS);
    this.#rearmInBackground();
  }

  #putWake(at: number | null) {
    if (this.#removed) return;
    this.ctx.storage.kv.put(APP_WAKE, at);
  }

  #wakeBy(at: number | null) {
    if (at === null || this.#removed) return;
    if (this.#waking) this.#reportedDuringWake = earliest(this.#reportedDuringWake, at);
    const held = this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null;
    if (held === null || at < held) this.ctx.storage.kv.put(APP_WAKE, at);
  }

  #workQueued() {
    if (this.#removed) return;
    const before = this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null;
    this.#wakeBy(Date.now());
    if ((this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null) === before) return;
    this.#rearmInBackground();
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
    if (this.#removal() !== undefined) return true;
    const at =
      this.#suspended() && !this.#removed ? Date.now() + suspendedHostRecheck.ms : requested;
    this.#armed += 1;
    const turn = this.#armed;
    const set = await Effect.runPromise(
      Effect.tryPromise(async () => {
        if (turn !== this.#armed) return;
        if (at === null) await this.ctx.storage.deleteAlarm();
        else await this.ctx.storage.setAlarm(Math.max(at, Date.now() + 5));
      }).pipe(
        Effect.retry({ schedule: Schedule.exponential("100 millis"), times: 3 }),
        Effect.result,
      ),
    );
    if (turn !== this.#armed) return true;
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
    const app = (await this.#active())?.app;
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

  #armed = 0;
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
      version: this.#activeCache?.build ?? null,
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

  #rearm(startsWait = this.#hold === undefined ? 0 : RECHECK_MS): Promise<boolean> {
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
    const now = Date.now();
    if (this.#deliveryDeadline !== undefined)
      this.#deliveryDeadline = checkedAgainAt(this.#deliveryDeadline, now, DELIVERY_CHECK_MS);
    return this.#arm(
      nextAlarm({
        now,
        startsWait,
        unansweredUntil: this.ctx.storage.kv.get<Unanswered>(STARTS_UNANSWERED)?.until ?? null,
        databaseFull: this.#databaseFull() !== undefined,
        wake,
        events,
        outbox,
        heldUntil,
        recheck,
        delivery: this.#deliveryDeadline ?? null,
      }),
    );
  }

  #startDelivery(active: Active) {
    if (this.#delivering || !this.#mayDeliver()) return;
    const due = this.ctx.storage.kv.get<number | null>(EVENTS_DUE) ?? null;
    if (due === null || due > Date.now()) return;
    this.#delivering = true;
    const rings = this.#rings;
    this.#opened();
    this.#deliveryDeadline = Date.now() + DELIVERY_CHECK_MS;
    this.#rearmInBackground();
    this.#deliverAccountEvents(active)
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
        if (this.#open > 1) this.#rearmInBackground();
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

  #mayDeliver() {
    return this.#hooksPaused === 0 && !this.#removed;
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
    active: Active,
    event: AccountEvent,
  ): Promise<{ readonly next: number | null | undefined } | "released"> {
    const { app } = active;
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
    if (!this.#mayDeliver() || (claim !== undefined && hookMs < SHORTEST_HOOK_MS)) {
      if (claim !== undefined) await this.#release(app, event.id, claim);
      return "released";
    }
    const deadline = hookDeadline(hookMs);
    const hostWritten = (message: string) => message === deadline || message === NOT_A_RESULT;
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
    const answered = await this.#call(
      active,
      "accountEvent()",
      (entry, db) => entry.accountEvent({ ...event, trace, invocation: id }, db),
      { ms: hookMs, starts: true, tail: { id, rpc: "accountEvent" } },
    )
      .then(
        ({ value }) => hookResult(value),
        (error: unknown) => {
          crashed = error;
          return describeError(error) === deadline
            ? failure("HookFailed", deadline)
            : failure(hookTag(error instanceof Error ? error.name : undefined), "");
        },
      )
      .finally(() => {
        this.#hostCalls.delete(id);
        if (this.#deliveringEvent === event) this.#deliveringEvent = undefined;
      });
    const result: AccountEventResult =
      answered.ok || hostWritten(answered.error.message)
        ? answered
        : {
            ...answered,
            error: {
              reason: "HookFailed",
              message: `The hook failed with ${answered.error.reason}; its call is ${id}.`,
            },
          };
    const tag = answered.ok
      ? null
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
      version: active.build,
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

  async #deliverAccountEvents(active: Active) {
    const pending = await controlCall<{ events: ReadonlyArray<AccountEvent>; next: number | null }>(
      this.env,
      CapabilityPaths.events(active.app, "due"),
      {},
    );
    let next = pending.next;
    for (const event of pending.events) {
      if (!this.#mayDeliver()) {
        next = Date.now();
        break;
      }
      const call = this.#deliverOne(active, event);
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

  #recheckSoon(after = 0) {
    if (this.#removed) return;
    this.ctx.storage.kv.put(RECHECK, Date.now() + after);
    this.#rearmInBackground();
  }

  #opened() {
    this.#open += 1;
    this.#keepLoaded();
  }

  #closed() {
    this.#open -= 1;
    if (this.#open > 0) return;
    this.#keepLoaded();
    this.#drained?.();
    this.#recheckSoon();
  }

  async #drain() {
    const began = Date.now();
    const open = this.#open;
    if (this.#open > 0)
      await Promise.race([
        new Promise<void>((resolve) => {
          this.#drained = resolve;
        }),
        new Promise<void>((resolve) => setTimeout(resolve, DRAIN_MS)),
      ]);
    this.#drained = undefined;
    return `open calls ${open} (${Date.now() - began} ms)`;
  }

  #described = new Map<string, AppDescription>();

  async #describeBuild(app: string, build: string): Promise<AppDescription> {
    const known = this.#described.get(build);
    if (known !== undefined) return known;
    const entrypoint = await this.#entry(app, build);
    console.log(`[apps-host load] ${app} build ${build}: loaded; calling describe()`);
    const description = await within(DESCRIBE_MS, describing, entrypoint.describe()).catch(
      async (error: unknown) => {
        await this.#dropUnlessActive(build);
        throw error;
      },
    );
    if (description.startFailure?.reason === "start-failed") await this.#dropUnlessActive(build);
    console.log(`[apps-host load] ${app} build ${build}: describe() answered`);
    this.#described.clear();
    this.#described.set(build, description);
    return description;
  }

  async describe(app: string, build: string): Promise<Result<AppDescription>> {
    if (this.#leaving()) return appRemoved;
    try {
      return { ok: true, value: await this.#describeBuild(app, build) };
    } catch (error) {
      return failure("DescribeFailed", describeError(error));
    }
  }

  async deploy(app: string, build: string, owner: string): Promise<Result<PreparedBuild>> {
    if (this.#leaving()) return appRemoved;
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
    if (this.#leaving()) {
      release();
      return appRemoved;
    }
    this.#hold = mine;
    this.#keepLoaded();
    steps.done("hold");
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
      const previous = await this.#active();
      mark(marker);
      alive = setInterval(
        () => mark({ ...marker, until: Date.now() + DEPLOY_DEAD_AFTER_MS }),
        DEPLOY_ALIVE_EVERY_MS,
      );
      resume = await this.#pauseHooks();
      steps.done("hooks");
      steps.done("drain", await this.#drain());
      if (previous !== undefined) this.#stop("The app was deployed again");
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
      const releaseMigrate = await this.#permit();
      const migrated: MigrateResult = await this.#call(
        { app, build },
        "migrate()",
        (entry, db) => entry.migrate(db),
        { ms: MIGRATE_MS, starts: false, admit: false },
      )
        .then(({ value }) => value)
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
      this.#started = build;
      mark({ ...marker, applied: migrated.applied });
      const fullBefore = this.ctx.storage.kv.get<DatabaseFull>(DATABASE_FULL);
      if (fullBefore !== undefined)
        this.ctx.storage.kv.put(DATABASE_FULL, {
          bytes: fullBefore.bytes,
          limit: fullBefore.limit,
          at: fullBefore.at,
        } satisfies DatabaseFull);
      const unknown = migrated.unknown;
      this.#invocation({
        ...migrateRow,
        durationMs: Date.now() - migrateStarted,
        outcome: "ok",
        errorTag: unknown.length === 0 ? null : "UnknownMigrations",
        errorMessage: unknown.length === 0 ? null : unknownMigrationsMessage(unknown),
      });
      this.ctx.storage.kv.put(AWAITING_RECORD, { build, until: Date.now() + AWAITING_RECORD_MS });
      const active: Active = { app, build, description };
      await this.#setActive(active);
      this.#generation += 1;
      this.ctx.storage.kv.delete(DATABASE_AHEAD);
      this.#keepOnly(build);
      let failure = description.startFailure;
      const woke =
        (await this.#mayStart(app)) === true ? await this.#runWake(active, "deploy") : undefined;
      if (woke === undefined) this.#wakeBy(Date.now());
      else if ("report" in woke) {
        failure = woke.report.status.failure;
        if (this.#databaseFull() !== undefined) await this.#cleanUpWhileFull(active);
      } else {
        failure = description.startFailure ?? {
          reason: "start-failed",
          message: `The app's first start after this deploy failed: ${woke.error}`,
          settings: [],
          at: Date.now(),
        };
        this.#noteStart(failure, build);
      }
      await this.#rearm();
      steps.done("migrate and start");
      steps.ended(null, null);
      return { ok: true, value: { migrated, description, failure } };
    } catch (error) {
      steps.ended("DeployFailed", describeError(error));
      if (this.ctx.storage.kv.get<{ readonly build: string }>(AWAITING_RECORD)?.build === build)
        this.ctx.storage.kv.delete(AWAITING_RECORD);
      await this.#dropUnlessActive(build);
      return failure("DeployFailed", describeError(error));
    } finally {
      if (alive !== undefined) clearInterval(alive);
      if (this.ctx.storage.kv.get<DeployMarker>(DEPLOYING)?.build === build)
        this.ctx.storage.kv.delete(DEPLOYING);
      if (this.#hold === mine) this.#hold = undefined;
      this.#keepLoaded();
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
      errorMessage: stoppedDeploy(applied),
      bytesOut: null,
    });
  }

  #databaseAhead(): DatabaseAhead | undefined {
    return this.ctx.storage.kv.get<DatabaseAhead>(DATABASE_AHEAD);
  }

  async fetch(request: Request): Promise<Response> {
    if (new URL(request.url).hostname === "host.internal") return this.changes(request);
    if (this.#leaving())
      return new Response("This app was removed.", {
        status: 404,
        headers: { [NOT_RUN_HEADER]: "1" },
      });
    if (this.#suspended()) return platformStopResponse(platformStops.organizationNotNamed(), 403);
    await this.#hold;
    await this.#othersDeploy();
    const active = await this.#active();
    if (active === undefined) {
      console.log(
        `[apps-host app] ${request.method} ${new URL(request.url).pathname} answered 404: the app has no active version`,
      );
      return new Response("This app has no active version.", {
        status: 404,
        headers: { [NOT_RUN_HEADER]: "1" },
      });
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
        headers: { "content-type": "application/json", [NOT_RUN_HEADER]: "1" },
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
    this.#calls.add(call);
    const stopped = new AbortController();
    this.#stopping.set(call.row.id, stopped);
    let live: Live | undefined;
    // external: the app reports once its body has been sent and the work the request started has ended, so the invocation stays open until then, bounded.
    const settle = (failed: boolean) => {
      const settling = live;
      live = undefined;
      if (settling === undefined) return;
      if (failed)
        settling.invocation.abortTransactions("The call failed with this transaction open");
      this.ctx.waitUntil(
        this.#settle(settling, active, "the call", { starts: true }, REPORT_AFTER_BODY_MS),
      );
    };
    const record = (
      outcome: InvocationOutcome,
      statusCode: number | null,
      bytesOut: number | null,
      error?: unknown,
      failure?: { readonly tag: string; readonly message: string },
      complete = false,
    ) => {
      this.#calls.delete(call);
      this.#stopping.delete(call.row.id);
      this.#awaitTail(call.row.id, "serve", call.row.startedAt);
      if (statusCode === 404)
        console.log(
          `[apps-host app] ${call.row.name} answered 404 from build ${call.row.version}, ${Date.now() - call.row.startedAt} ms after it began`,
        );
      const ended: Invocation = {
        ...call.row,
        ...started,
        durationMs: Date.now() - call.row.startedAt,
        outcome: call.cutOff && !complete ? "cut_off" : outcome,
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
      };
      this.#keep((records) => records.finish(ended));
    };
    let startFailed: string | undefined;
    let started: StartOf | undefined;
    let defect: AppDefect | null = null;
    let response: Response;
    try {
      const admitted = await this.#admit(active.app, active.build);
      const entry = await this.#entry(active.app, active.build);
      const limit = this.#firstResponseLimit(active.description);
      const withDeadline = new Headers(request.headers);
      withDeadline.delete(PINS_HEADER);
      const context = parseJson<CallContext>(request.headers.get(CALL_HEADER));
      const firstResponseBy = Date.now() + limit.ms;
      if (context !== null)
        withDeadline.set(CALL_HEADER, JSON.stringify({ ...context, firstResponseBy }));
      // external: Workers RPC refuses a request that carries an AbortSignal unless an experimental flag is set, so the app reads its deadline from the call header, and a call the host stops loses its database instead.
      const toApp = new Request(request.url, {
        method: request.method,
        headers: withDeadline,
        redirect: request.redirect,
        ...(request.body === null
          ? {}
          : { body: asDeclared(request.body, request.headers), duplex: "half" }),
      } as RequestInit);
      const opened = this.#openInvocation(active.build);
      live = opened;
      const stop = () => {
        const reason =
          stopped.signal.reason instanceof Error
            ? stopped.signal.reason.message
            : "The call was stopped";
        call.cutOff = true;
        opened.cutOff(reason);
        call.cutBody?.(reason);
      };
      if (stopped.signal.aborted) stop();
      else stopped.signal.addEventListener("abort", stop, { once: true });
      const db = opened.invocation.bridge as unknown as AppInvocation;
      response = await this.#held(admitted, active.build, () =>
        Promise.race([
          within(
            limit.ms,
            "The app's reply",
            entry.serve(toApp, db).then((answered) => {
              if (Date.now() < firstResponseBy && !call.cutOff) return answered;
              void answered.body?.cancel().catch(() => undefined);
              if (call.cutOff) throw new CallStopped("The call was stopped before it answered");
              throw new Error(`The app's reply did not answer within ${limit.ms} ms`);
            }),
          ),
          opened.cut.then((reason) => {
            throw new CallStopped(`The call was stopped before it answered: ${reason}`);
          }),
        ]).catch((error: unknown) => {
          if (error instanceof Error && error.message.includes("did not answer within")) {
            throw new FirstResponseTimeout(
              limit.declared
                ? `The app did not start answering within ${limit.ms / 1000} s, the limit it declares for the time to its first response header (Http.declare({ firstResponse })), so Executor stopped waiting. This host allows up to ${limit.ceiling / 1000} s.`
                : `The app did not start answering within ${limit.ms / 1000} s, Executor's limit for the time to an app's first response header, so Executor stopped waiting. The body itself may then stream for as long as it needs. An app that needs longer before its first byte can declare a longer limit with Http.declare({ firstResponse }), up to ${limit.ceiling / 1000} s on this host.`,
            );
          }
          throw error;
        }),
      );
      started = startOf(admitted);
    } catch (error) {
      settle(true);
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
      if (call.cutOff || error instanceof StartStopped || error instanceof CallStopped) {
        const stop = platformStops.appStopped(
          error instanceof StartStopped || error instanceof CallStopped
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
      settle(false);
      this.#closed();
      return withoutHostHeaders(new Response(null, response));
    }
    let done = false;
    let bytes = 0;
    let peeked = "";
    const decoder = new TextDecoder();
    const finish = (error?: unknown, failed = false) => {
      if (done) return;
      done = true;
      call.cutBody = undefined;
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
        error === undefined,
      );
      settle(failed);
      this.#closed();
    };
    const stoppedWhile = (reason: string | undefined) =>
      `The app was stopped while it was answering (${reason ?? this.#stoppedBecause ?? "it was deployed again or removed"}), so this response is incomplete`;
    const reader = response.body.getReader();
    let ended = false;
    const end = (
      controller: ReadableStreamDefaultController<Uint8Array>,
      how: { readonly frame: Uint8Array } | { readonly error: unknown } | "close",
    ) => {
      if (ended) return;
      ended = true;
      if (how === "close") controller.close();
      else if ("frame" in how) {
        controller.enqueue(how.frame);
        controller.close();
      } else controller.error(how.error);
    };
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        call.cutBody = (reason) => {
          if (done || ended) return;
          const cut = new Error(`${stoppedWhile(reason)}.`);
          finish(cut, true);
          void reader.cancel(cut).catch(() => undefined);
          end(controller, framed ? { frame: cutFrame(cut.message) } : { error: cut });
        };
        if (call.cutOff) call.cutBody(this.#stoppedBecause ?? "The call was stopped");
      },
      pull: async (controller) => {
        try {
          const chunk = await reader.read();
          if (ended) return;
          if (chunk.done) {
            finish();
            if (framed) end(controller, { frame: completeFrame() });
            else end(controller, "close");
          } else {
            bytes += chunk.value.byteLength;
            if (call.row.kind === "tool" && peeked.length < TOOL_RESULT_PEEK_BYTES)
              peeked += decoder.decode(chunk.value, { stream: true });
            controller.enqueue(framed ? dataFrame(chunk.value) : chunk.value);
          }
        } catch (thrown) {
          if (ended) return;
          const cpu = this.#cpuStop(thrown);
          const error = cpu === undefined ? thrown : new PlatformStopped(cpu);
          finish(
            cpu === undefined ? error : Object.assign(new Error(cpu.message), { name: cpu.tag }),
            true,
          );
          if (framed && cpu !== undefined)
            end(controller, { frame: cutFrame(platformStopFrame(cpu)) });
          else if (framed)
            end(controller, {
              frame: cutFrame(
                call.cutOff
                  ? `${stoppedWhile(undefined)}: ${describeError(error)}`
                  : `The app's response failed while it was being sent, so it is incomplete: ${describeError(error)}`,
              ),
            });
          else end(controller, { error });
        }
      },
      cancel: (reason) => {
        ended = true;
        live?.invocation.stop();
        finish();
        return reader.cancel(reason);
      },
    });
    if (!framed) {
      return withoutHostHeaders(new Response(body, response));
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

  async alarm(): Promise<void> {
    this.#cleanUpDue = true;
    this.#cleanUpFollows = false;
    try {
      await this.#alarmed();
    } finally {
      this.#cleanUpDue = this.#cleanUpFollows;
    }
  }

  async #alarmed(): Promise<void> {
    if (this.#removal() !== undefined || this.#gone()) {
      await this.#carryOnRemoving();
      return;
    }
    if (this.#suspended()) {
      await this.#arm(null);
      return;
    }
    this.#closeOrphanedCalls();
    this.ctx.storage.kv.put(RECHECK, null);
    await this.#othersDeploy();
    if (this.#hold !== undefined) {
      this.#recheckSoon(RECHECK_MS);
      return;
    }
    const active = await this.#active();
    if (active === undefined) {
      await this.#rearm(START_RETRY_CEILING_MS);
      return;
    }
    this.#keep((records) => this.#cleanUpRecords(records));
    this.#pruneAdmissions();
    this.#closeUnanswered();
    if (this.#wantsToStart(active)) {
      const allowed = this.#startsWait() ? undefined : await this.#mayStart(active.app);
      if (this.#gone()) return;
      if (allowed === undefined) {
        await this.#rearm();
        return;
      }
      if (!allowed) {
        await this.#arm(Date.now() + suspendedHostRecheck.ms);
        return;
      }
    }
    if (this.#databaseFull() !== undefined) {
      if (this.#databaseFull()?.cleanedAt === undefined && !(await this.#cleanupNotYet()))
        await this.#cleanUpWhileFull(active);
      if (this.#databaseFull() !== undefined) {
        await this.#rearm();
        return;
      }
    }
    this.#startDelivery(active);
    if (this.#outboxDue(active)) await this.#lookForEvents(active);
    const wakeAt = this.ctx.storage.kv.get<number | null>(APP_WAKE) ?? null;
    if (
      wakeAt !== null &&
      wakeAt <= Date.now() + 5 &&
      !this.#wakeHeld() &&
      !(await this.#wakeRefused(active.build))
    ) {
      this.#countWake();
      await this.#runWake(active, "alarm");
    }
    await this.#rearm();
  }

  #due(key: string): boolean {
    const at = this.ctx.storage.kv.get<number | null>(key) ?? null;
    return at !== null && at <= Date.now() + 5;
  }

  #wantsToStart(active: Active): boolean {
    return (
      this.#databaseFull() !== undefined ||
      this.#due(EVENTS_DUE) ||
      this.#due(APP_WAKE) ||
      this.#outboxDue(active)
    );
  }

  #startsWait(): boolean {
    const until = this.ctx.storage.kv.get<Unanswered>(STARTS_UNANSWERED)?.until ?? null;
    return stillWaiting(until, Date.now());
  }

  #startsUnanswered() {
    const times = this.ctx.storage.kv.get<Unanswered>(STARTS_UNANSWERED)?.times ?? 0;
    const longest = Math.min(START_RETRY_CEILING_MS, START_RETRY_FIRST_MS * 2 ** times);
    const wait = longest * (0.5 + Math.random() / 2);
    this.ctx.storage.kv.put<Unanswered>(STARTS_UNANSWERED, {
      times: times + 1,
      until: Date.now() + wait,
    });
  }

  async #mayStart(app: string): Promise<boolean | undefined> {
    const owner = this.ctx.storage.kv.get<string>(OWNER) ?? null;
    try {
      const response = await within(
        CONTROL_CALL_MS,
        "The host's control plane",
        this.env.CONTROL.fetch(`https://control.internal${CapabilityPaths.mayStart(app)}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ owner }),
        }),
      );
      if (!response.ok) throw new Error(`The host's control plane answered ${response.status}`);
      const answer = (await response.json()) as { readonly allowed?: unknown };
      if (typeof answer.allowed !== "boolean")
        throw new Error("The host's control plane gave no answer");
      this.ctx.storage.kv.delete(STARTS_UNANSWERED);
      return answer.allowed;
    } catch (error) {
      console.error(
        `The app did not start its due work: whether it may was not answered. ${describeError(error)}`,
      );
      this.#startsUnanswered();
      return undefined;
    }
  }

  async accountEvents(): Promise<void> {
    if (this.#gone()) return;
    this.#rings += 1;
    this.ctx.storage.kv.put(EVENTS_DUE, Date.now());
    this.#recheckSoon();
  }

  async restart(): Promise<Result<null>> {
    if (this.#leaving()) return appRemoved;
    let release: () => void = () => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = this.#deployQueue;
    this.#deployQueue = before.then(() => mine);
    await before;
    if (this.#leaving()) {
      release();
      return appRemoved;
    }
    this.#hold = mine;
    this.#keepLoaded();
    try {
      return await this.#restartHeld();
    } finally {
      if (this.#hold === mine) this.#hold = undefined;
      this.#keepLoaded();
      release();
    }
  }

  // external: every call reads the app's settings afresh, so new settings need no restart of code; the runner, which schedules the app's jobs, starts again with them in the next wake().
  async #restartHeld(): Promise<Result<null>> {
    const startedAt = Date.now();
    try {
      const resume = await this.#pauseHooks();
      try {
        if ((await this.#active()) !== undefined) this.#wakeBy(Date.now());
      } finally {
        resume();
      }
      return { ok: true, value: null };
    } catch (error) {
      const message = `The app could not be restarted for its new settings: ${describeError(error)}`;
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
    return this.#internalCall(`check:${setting}`, "CheckFailed", "check", (entry, db, call) =>
      entry.check({ setting }, db, call),
    );
  }

  #filesLedger: ReturnType<typeof filesLedger> | undefined;

  async #ledger() {
    const appBytes = this.env.APP_FILE_APP_BYTES;
    const writeBytes = this.env.APP_FILE_WRITE_BYTES;
    const app = (await this.#active())?.app ?? this.ctx.id.name;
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

  async accountCall<A>(app: string, call: AccountCall): Promise<Result<A>> {
    const context =
      call.operation === "token"
        ? await this.tokenContext(call.invocation, call.account)
        : undefined;
    const place = await this.#accountCalls.enter();
    if (place === undefined)
      return {
        ok: false,
        error: {
          reason: "RetryLater",
          message: `This app is asking for more accounts at once than Executor answers. This request waited ${accountCallLimits.waitMs / 1_000} seconds for its turn; ask for fewer at a time and try again.`,
          retryAfterMs: accountCallLimits.retryAfterMs,
        },
      };
    try {
      return await askControl<A>(
        this.env.CONTROL,
        CapabilityPaths.accounts(app, call.operation),
        this.#accountCallBody(call, context),
        { [ACCOUNT_LINE_HEADER]: accountLineHeader(place) },
      );
    } finally {
      place.leave();
    }
  }

  #accountCallBody(call: AccountCall, context: TokenContext | undefined) {
    switch (call.operation) {
      case "token":
        return {
          account: call.account,
          use: {
            caller: call.caller,
            ...context,
            delivering: this.#deliveringFor(call.account),
            checking: this.#checkingFor(call.account),
          },
        };
      case "owners":
        return { name: call.name };
      case "list":
        return { name: call.name, owner: call.owner };
      case "rejected":
        return { account: call.account, token: call.token };
    }
  }

  async tokenContext(invocation: string | null, account: AccountRef): Promise<TokenContext> {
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
    return this.#internalCall(
      `check:${account.name}`,
      "ProfileFailed",
      "checkCredential",
      (entry, db, call) => entry.checkCredential(account, credential, db, call),
    );
  }

  async readProfile(account: AccountRef): Promise<Result<AccountProfile>> {
    this.#checking.add(account);
    try {
      return await this.#internalCall(
        `profile:${account.name}`,
        "ProfileFailed",
        "checkAccount",
        (entry, db, call) => entry.checkAccount(account, db, call),
      );
    } finally {
      this.#checking.delete(account);
    }
  }

  async #internalCall<A>(
    name: string,
    failed: string,
    rpc: string,
    call: (entry: AppEntrypoint, db: AppInvocation, hostCall: HostCall) => Promise<Result<A>>,
  ): Promise<Result<A>> {
    if (this.#leaving()) return failure("AppUnavailable", "This app has no active version.");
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
    try {
      const { value: answer } = await this.#call(
        active,
        `${name}()`,
        (entry, db) => call(entry, db, { invocation: row.id }),
        { ms: INTERNAL_CALL_MS, starts: true, tail: { id: row.id, rpc } },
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

  #runWake(active: Active, via: "alarm" | "deploy"): Promise<Woken> {
    const woken = this.#wakes.then(() => this.#wakeOnce(active, via));
    this.#wakes = woken;
    return woken;
  }

  async #wakeOnce(active: Active, via: "alarm" | "deploy"): Promise<Woken> {
    if (this.#removed) return { error: "The app was removed." };
    if ((await this.#active())?.build !== active.build)
      return { error: "The app was deployed again." };
    this.#waking = true;
    this.#reportedDuringWake = null;
    const startedAt = Date.now();
    if (via === "alarm") this.#spaceFrom(startedAt);
    const row = {
      id: crypto.randomUUID(),
      kind: "wake" as const,
      name: "wake",
      via,
      callerUser: null,
      callerOrg: null,
      reference: null,
      traceId: null,
      version: active.build,
      startedAt,
      statusCode: null,
      bytesOut: null,
    };
    try {
      const { report, started } = await this.#call(
        active,
        "wake()",
        (entry, db) => entry.wake(db),
        {
          ms: WAKE_MS,
          starts: true,
          from: "wake",
          admit: via !== "deploy",
          tail: { id: row.id, rpc: "wake" },
        },
      );
      if (report === undefined)
        throw new Error(
          "wake() ended without a report the app host could take, so when the app is next due is not known",
        );
      const ahead = this.#databaseAhead();
      this.#invocation({
        ...row,
        ...started,
        durationMs: Date.now() - startedAt,
        outcome: "ok",
        errorTag: ahead === undefined ? null : "UnknownMigrations",
        errorMessage: ahead === undefined ? null : databaseAheadMessage(ahead.applied),
      });
      this.ctx.storage.kv.delete(WAKE_FAILURES);
      return { report };
    } catch (error) {
      const stopped = error instanceof CallStopped;
      this.#invocation({
        ...row,
        durationMs: Date.now() - startedAt,
        outcome: stopped ? "cut_off" : "crashed",
        errorTag: error instanceof Error ? error.name : null,
        errorMessage: describeError(error),
      });
      if (!this.#removed && !stopped) {
        const failures = (this.ctx.storage.kv.get<number>(WAKE_FAILURES) ?? 0) + 1;
        this.ctx.storage.kv.put(WAKE_FAILURES, failures);
        this.#putWake(
          earliest(
            Date.now() + Math.min(WAKE_RETRY_CEILING_MS, RECHECK_MS * 2 ** (failures - 1)),
            this.#reportedDuringWake,
          ),
        );
      }
      return { error: describeError(error) };
    } finally {
      this.#waking = false;
      this.#reportedDuringWake = null;
    }
  }

  async #lookForEvents(active: Active) {
    this.ctx.storage.kv.delete(EVENTS_RETRY);
    try {
      await this.#call(active, "eventsTaken()", (entry, db) => entry.eventsTaken(0, db), {
        ms: EVENTS_MS,
        starts: false,
      });
    } catch (error) {
      console.log(
        `[apps-host events] ${active.app}: the app's outbox could not be read (${describeError(error).slice(0, 200)}); trying again in ${EVENTS_RETRY_MS / 1000} s`,
      );
      this.#retryEvents();
    }
  }

  #outboxDue(active: Active): boolean {
    const at = this.ctx.storage.kv.get<number>(EVENTS_RETRY);
    return (
      (at !== undefined && at <= Date.now() + 5) ||
      (this.ctx.storage.kv.get(EVENTS_HELD) !== undefined && !this.#awaitingRecord(active.build))
    );
  }

  async records(request: RecordsRequest): Promise<Result<unknown>> {
    if (this.#gone()) return failure("AppUnavailable", "This app has no active version.");
    if (READS.has(request.op)) this.#closeUnanswered();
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
        return this.#queryDatabase(request.sql, request.params);
      case "runJob":
        return this.#intoApp("runJob", (entry, db) => entry.runJob({ name: request.job }, db));
      case "cancel":
      case "rerun": {
        const run = parseRunKey(request.run);
        if (run === undefined) return failure("RunNotFound", `${request.run} is not a run id.`);
        return request.op === "cancel"
          ? this.#intoApp("cancel", (entry, db) => entry.cancelRun(run, db))
          : this.#intoApp("rerun", (entry, db) => entry.rerunRun(run, db));
      }
    }
  }

  async #queryDatabase(
    sql: string,
    params: ReadonlyArray<string | number | null> | undefined,
  ): Promise<Result<unknown>> {
    if (this.#suspended())
      return failure("OrganizationNotNamed", platformStops.organizationNotNamed().message);
    await this.#hold;
    await this.#othersDeploy();
    const active = await this.#active();
    if (active === undefined) return failure("AppUnavailable", "This app has no active version.");
    const startedAt = Date.now();
    const row = {
      id: crypto.randomUUID(),
      kind: "query" as const,
      name: "database",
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
    try {
      const answer = await this.#database().readOnly({
        sql,
        params,
        maxRows: READ_LIMITS.maxRows,
        maxBytes: READ_LIMITS.maxBytes,
        maxCellChars: READ_LIMITS.maxCellChars,
      });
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
    }
  }

  async #intoApp(
    name: "runJob" | "cancel" | "rerun",
    act: (entry: AppEntrypoint, db: AppInvocation) => Promise<Result<unknown>>,
  ): Promise<Result<unknown>> {
    if (this.#leaving()) return failure("AppUnavailable", "This app has no active version.");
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
        kind: "run-control",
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
      kind: "run-control" as const,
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
    const rpc = name === "runJob" ? "runJob" : name === "cancel" ? "cancelRun" : "rerunRun";
    this.#opened();
    try {
      const { value: answer } = await this.#call(active, `${rpc}()`, act, {
        ms: RUN_CONTROL_MS,
        starts: true,
        tail: { id: row.id, rpc },
      });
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
    this.#stopping.get(invocation)?.abort(new Error("The call was stopped"));
  }

  async touch(missed?: { readonly failures: number; readonly error: string }): Promise<void> {
    if (this.#removal() !== undefined) {
      if (!this.#carryingOn) await this.#armRemoval(Date.now());
      return;
    }
    if (this.#gone()) return;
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

  #removal(): Removal | undefined {
    return this.ctx.storage.kv.get<Removal>(REMOVING);
  }

  #gone(): boolean {
    if (this.#removed) return true;
    const removal = this.#removal();
    if (removal === undefined || removal.step === "asked") return false;
    this.#removed = true;
    return true;
  }

  #leaving(): boolean {
    return this.#gone() || this.#removal() !== undefined;
  }

  readonly #awaitingRemoval = new Set<() => void>();
  #carryingOn = false;

  async remove(app: string): Promise<Result<AppRemoval>> {
    if (this.#removal() === undefined && !this.#removed) {
      // external: going back to a restore point brings back everything saved before it, so it is taken before the mark.
      const restorePoint = await this.#restorePoint();
      if (this.#removal() === undefined && !this.#removed)
        this.ctx.storage.kv.put<Removal>(REMOVING, {
          app,
          step: "asked",
          failures: 0,
          since: Date.now(),
          ...(restorePoint === undefined ? {} : { restorePoint }),
        });
    }
    if (this.#removal() === undefined) return { ok: true, value: { removed: true } };
    const removed = this.#removedSoon();
    try {
      if (!this.#carryingOn) await this.#armRemoval(Date.now());
    } catch (error) {
      return failure("RemoveFailed", describeError(error));
    }
    return { ok: true, value: { removed: await removed } };
  }

  // external: only Cloudflare has restore points; workerd elsewhere refuses to give one.
  async #restorePoint(): Promise<string | undefined> {
    try {
      return await this.ctx.storage.getCurrentBookmark();
    } catch {
      return undefined;
    }
  }

  async giveBack(app: string): Promise<Result<GivenBack>> {
    if (
      this.#removal() !== undefined ||
      (await this.ctx.storage.get(ACTIVE)) !== undefined ||
      this.#carryingOn
    )
      return failure("NotGivenBack", "This app is still here, so nothing was given back to it.");
    const answer = await askControl<GivenBack & { readonly restorePoint?: string }>(
      this.env.CONTROL,
      CapabilityPaths.kept(app, "give-back"),
      {},
    );
    if (!answer.ok) return answer;
    const { left, restorePoint } = answer.value;
    if (left) return { ok: true, value: { left } };
    if (restorePoint === undefined)
      return failure("NotGivenBack", "No restore point of this app is kept.");
    await this.ctx.storage.onNextSessionRestoreBookmark(restorePoint);
    // external: the restore happens when the object starts again, and aborting before the reply is sent would lose it.
    this.ctx.waitUntil(
      new Promise((resolve) => setTimeout(resolve, 100)).then(() => this.ctx.abort("Restoring")),
    );
    return { ok: true, value: { left: false } };
  }

  #removedSoon(): Promise<boolean> {
    return new Promise((resolve) => {
      const settle = (removed: boolean) => {
        clearTimeout(limit);
        this.#awaitingRemoval.delete(done);
        resolve(removed);
      };
      const done = () => settle(true);
      const limit = setTimeout(() => settle(false), REMOVAL_ANSWER_MS);
      this.#awaitingRemoval.add(done);
    });
  }

  async #armRemoval(at: number): Promise<void> {
    this.#armed += 1;
    await this.ctx.storage.setAlarm(at);
    await this.ctx.storage.sync();
    const app = this.#removal()?.app;
    if (typeof app === "string")
      await this.env.WAKES?.getByName(WAKE_BOOK)
        .book(app, at)
        .catch((error: unknown) =>
          console.error(
            `[apps-host] removing ${app}: its next try could not be written into the wake book: ${describeError(error)}`,
          ),
        );
  }

  async #askRemoval(app: string, step: RemovalStep, details: object = {}) {
    const answer = await askControl<RemovalAnswer | null>(
      this.env.CONTROL,
      CapabilityPaths.removal(app, step),
      details,
    );
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.value;
  }

  async #beginRemoval(app: string, mark: Removal): Promise<Removal> {
    const begin = async (restorePoint: string | undefined) => {
      const answer = await this.#deliveringDuring(
        this.#askRemoval(app, "begin", { restorePoint: restorePoint ?? null }),
      );
      if (typeof answer?.keep !== "boolean")
        throw new Error("the answer does not say whether what the app had is kept");
      return answer;
    };
    const answer = await begin(mark.restorePoint);
    if (!answer.keep) return mark;
    if (answer.saved === true) return { ...mark, keep: true };
    const restorePoint = mark.restorePoint ?? (await this.#restorePointWithoutMark(mark));
    if (restorePoint === undefined || (await begin(restorePoint)).saved !== true)
      throw new Error("the point the app can go back to is not saved yet");
    return { ...mark, restorePoint, keep: true };
  }

  // external: if the host stops while the mark is gone, whoever asked for the removal finds the app still there and asks again.
  async #restorePointWithoutMark(mark: Removal): Promise<string | undefined> {
    this.ctx.storage.kv.delete(REMOVING);
    try {
      await this.ctx.storage.sync();
      return await this.#restorePoint();
    } finally {
      this.ctx.storage.kv.put<Removal>(REMOVING, mark);
    }
  }

  // external: a removal leaves no other alarm to deliver account events, and its first step is answered once the app has unlinked its accounts or their time is up.
  async #deliveringDuring<A>(step: Promise<A>): Promise<A> {
    let ended = false;
    const bounded = within(REMOVAL_BEGIN_MS, "The first step of the removal", step).finally(() => {
      ended = true;
    });
    const delivering = async () => {
      while (!ended && (await this.#deliverWhileLeaving()))
        await new Promise<void>((resolve) => setTimeout(resolve, REMOVAL_EVENTS_MS));
    };
    await Promise.race([bounded, delivering()]);
    return bounded;
  }

  async #deliverWhileLeaving(): Promise<boolean> {
    if (this.#hold !== undefined || this.#delivering || !this.#due(EVENTS_DUE)) return true;
    if (this.#suspended() || this.#databaseFull() !== undefined || this.#startsWait()) return true;
    const active = await this.#active();
    if (active === undefined) return true;
    const allowed = await this.#mayStart(active.app);
    if (allowed === true) this.#startDelivery(active);
    return allowed !== false;
  }

  async #stopForGood(mark: Removal): Promise<Removal> {
    let release: () => void = () => {};
    const mine = new Promise<void>((resolve) => {
      release = resolve;
    });
    const before = this.#deployQueue;
    this.#deployQueue = before.then(() => mine);
    await before;
    this.#hold = mine;
    try {
      await this.#drain();
      const stopped: Removal = { ...mark, step: "cleaning" };
      this.ctx.storage.kv.put(REMOVING, stopped);
      await this.#setActive(undefined);
      await this.ctx.storage.sync();
      this.#removed = true;
      return stopped;
    } finally {
      if (this.#hold === mine) this.#hold = undefined;
      release();
    }
  }

  async #purgeFiles({ app, keep }: { readonly app: string; readonly keep: boolean }) {
    const purged = await this.env.CONTROL.fetch(
      `https://control.internal${
        keep ? CapabilityPaths.kept(app, "hold") : `/files/${encodeURIComponent(app)}/purge?batch`
      }`,
      { method: "POST" },
    );
    const answer = (await purged.json().catch(() => null)) as {
      readonly ok?: unknown;
      readonly value?: { readonly left?: unknown } | null;
      readonly error?: { readonly message?: unknown };
    } | null;
    if (!purged.ok || answer?.ok !== true)
      throw new Error(
        `the app's files could not be removed (${purged.status}${typeof answer?.error?.message === "string" ? `: ${answer.error.message}` : ""})`,
      );
    return answer.value?.left !== true;
  }

  async #reportLate(mark: Removal, step: string): Promise<Removal> {
    const since = mark.since ?? Date.now();
    if (
      mark.app === null ||
      mark.told === true ||
      !removalIsLate({ failures: mark.failures, since }, Date.now())
    )
      return mark;
    return this.#askRemoval(mark.app, "late", { failures: mark.failures, since, step }).then(
      () => ({ ...mark, told: true }),
      () => mark,
    );
  }

  // external: Cloudflare can end an alarm half way without running its catch, so a try counts as failed until it says otherwise.
  async #carryOnRemoving(): Promise<void> {
    let mark = this.#removal();
    if (mark === undefined) return;
    if (this.#carryingOn) {
      await this.ctx.storage.setAlarm(Date.now() + REMOVAL_SPARE_MS);
      return;
    }
    const { app, failures } = mark;
    const turnEnds = Date.now() + REMOVAL_TURN_MS;
    let step = "book its next try";
    this.#carryingOn = true;
    console.log(
      `[apps-host] removing ${app ?? "an app"}: cleaning up (attempt ${failures + 1}), with ${this.#calls.size} calls open`,
    );
    try {
      await this.ctx.storage.setAlarm(turnEnds + REMOVAL_SPARE_MS);
      mark = { ...(await this.#reportLate(mark, "clean up")), failures: failures + 1 };
      this.ctx.storage.kv.put(REMOVING, mark);
      step = "unlink the app's accounts";
      if (mark.step === "asked") {
        if (app !== null) mark = await this.#beginRemoval(app, mark);
        step = "stop the app";
        mark = await this.#stopForGood(mark);
      } else if (app !== null && mark.keep === true) {
        await this.#beginRemoval(app, mark);
      }
      this.#removed = true;
      step = "stop the app's open calls";
      await this.#pauseHooks();
      this.#stop("The app was removed");
      step = "delete the app's database";
      this.ctx.facets.delete(APP_DATABASE_FACET);
      if (app !== null) {
        step = "remove the app's files";
        while (!(await this.#purgeFiles({ app, keep: mark.keep === true })))
          if (Date.now() > turnEnds) {
            mark = await this.#reportLate({ ...mark, failures }, step);
            this.ctx.storage.kv.put(REMOVING, mark);
            await this.#armRemoval(Date.now());
            return;
          }
        step = "forget the app";
        await this.#askRemoval(app, "finish");
      }
      // external: this deletes the alarm in the same write, so a stop leaves either both or neither.
      step = "delete the app host's own records";
      await this.ctx.storage.deleteAll();
      if (app !== null) {
        step = "forget the app's wakes";
        await this.env.WAKES?.getByName(WAKE_BOOK).forget(app);
        await this.env.STARTS?.getByName(START_GATE).forget(app);
      }
      for (const done of this.#awaitingRemoval) done();
    } catch (error) {
      const wait = removalRetryMs(failures + 1);
      console.error(
        `[apps-host] removing ${app ?? "an app"}: attempt ${failures + 1} could not ${step}: ${describeError(error)}; trying again in ${wait / 1000} s`,
      );
      this.ctx.storage.kv.put(
        REMOVING,
        await this.#reportLate({ ...mark, failures: failures + 1 }, step),
      );
      await this.#armRemoval(Date.now() + wait);
    } finally {
      this.#carryingOn = false;
    }
  }
}

const TOUCH_BATCH = 20;

// external: workerd lets requests to one Durable Object share a promise but not different objects in one isolate, so the gate on starting apps is its own object.
export class StartGate extends DurableObject<Environment> {
  #permits: Semaphore.Semaphore | undefined;
  readonly #leases = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #kept = new Map<string, Kept>();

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

  keep(app: string, note: KeepNote): Promise<void> {
    if ((this.#kept.get(app)?.order ?? 0) > note.order) return Promise.resolve();
    this.#letGo(app);
    const idleMs = (this.env.APP_WORKER_IDLE_SECONDS ?? defaultAppWorkerIdleSeconds) * 1000;
    const holdMs = note.busy ? BUSY_HOLD_MS : idleMs;
    return new Promise((letGo) => {
      const timer =
        holdMs === 0
          ? undefined
          : setTimeout(() => this.#letGo(app), Math.min(holdMs, LONGEST_TIMEOUT_MS));
      this.#kept.set(app, { ...note, letGo, timer });
      this.#trim();
    });
  }

  async forget(app: string): Promise<void> {
    this.#letGo(app);
  }

  #letGo(app: string) {
    const held = this.#kept.get(app);
    if (held === undefined) return;
    clearTimeout(held.timer);
    this.#kept.delete(app);
    held.letGo();
  }

  // external: a Map lists its entries in the order they were set, and every note sets its app anew, so the first is the one idle longest.
  #trim() {
    const limit = this.env.APP_WORKERS ?? defaultAppWorkerLimit;
    for (const [app, held] of this.#kept) {
      if (this.#kept.size <= limit) return;
      if (!held.busy) this.#letGo(app);
    }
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
  NOT_RUN_HEADER,
  BODY_FRAMES_HEADER,
  BODY_LENGTH_HEADER,
];

const withoutHostHeaders = (response: Response) => {
  for (const reserved of RESERVED_RESPONSE_HEADERS) response.headers.delete(reserved);
  return response;
};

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

// external: FixedLengthStream errors its readable side when the body runs past or stops short of its length, so the pipe's error is the readable side's error, which the app's code reads.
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
      const message = unfinishedBuild(started ? "build" : "queue", BUILD_DEADLINE_MS / 1000);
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
        lean: request.headers.get(leanBuildHeader) !== null,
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
        return json(await env.APPS.getByName(route.app).deploy(route.app, build, owner));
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
      case "addresses": {
        const { addresses } = (await request.json()) as {
          readonly addresses: ReadonlyArray<string>;
        };
        return Response.json(refusedAddresses(env, addresses));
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
        return json(await env.APPS.getByName(route.app).remove(route.app));
      case "give-back":
        return json(await env.APPS.getByName(route.app).giveBack(route.app));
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
    const { request, drain } = drainedRequest(incoming);
    const response = await routeRequest(request, env, build).catch((error: unknown) =>
      json({ error: describeError(error) }, 500),
    );
    return drainedResponse(response, drain);
  },
});

export default hostFetch(buildRoute);
