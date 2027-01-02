import type {
  AppDescription,
  MigrateResult,
  StartFailure,
} from "../../../apps-next/src/contract.ts";
import type { CallsFilter, Invocation, RunsFilter } from "../worker/records.ts";

export interface StoredBuild {
  readonly mainModule: string;
  readonly modules: Readonly<
    Record<
      string,
      string | { readonly js: string } | { readonly json: unknown } | { readonly text: string }
    >
  >;
  readonly url: string;
  readonly vendor: string | null;
  /**
   * The version of the app contract the build was made for (`CONTRACT_VERSION` of `apps`).
   * Absent from a build made before it was stamped, which is contract version 1.
   */
  readonly contractVersion?: number | undefined;
}

export interface BuiltApp {
  readonly mainModule: string;
  readonly modules: StoredBuild["modules"];
  readonly vendor: string | null;
  readonly contractVersion: number;
  readonly installMs: number;
  readonly bundleMs: number;
  readonly vendorMs: number;
  readonly vendorCached: boolean;
  readonly elapsedMs: number;
  readonly page?:
    | {
        readonly files: ReadonlyArray<{ readonly path: string; readonly base64: string }>;
        readonly buildMs: number;
      }
    | undefined;
  /** The app's preview (`preview.ts`): its page, server and SQLite glue for one sandboxed tab. */
  readonly preview?:
    | {
        readonly files: ReadonlyArray<{ readonly path: string; readonly base64: string }>;
        readonly buildMs: number;
      }
    | undefined;
  /** What the build skipped without failing, such as a preview it could not build. */
  readonly warnings?: ReadonlyArray<string> | undefined;
  /** Says which `apps` release built the app when package.json names an older one. */
  readonly appsVersion?: string | undefined;
}

export interface BuildFailure {
  readonly reason: "BuildFailed";
  readonly message: string;
  /** The app's own file the build refused to compile because it is over the compiled-file limit. */
  readonly tooLargeFile?: string | undefined;
  /** The platform stopped the build, and the one retry after it, for using too much memory. */
  readonly outOfMemory?: true | undefined;
}

export type BuildOutcome =
  | { readonly ok: true; readonly value: BuiltApp }
  | { readonly ok: false; readonly error: BuildFailure };

export interface DatabaseFullFact {
  readonly bytes: number;
  readonly limit: number;
  readonly at: number;
}

export interface RunningBuild {
  readonly build: string;
  readonly description: AppDescription;
  readonly databaseFull?: (DatabaseFullFact & { readonly message: string }) | null;
}

export interface AppRemoval {
  readonly removed: boolean;
}

export interface PreparedBuild {
  readonly migrated: MigrateResult;
  readonly description: AppDescription;
  readonly failure: StartFailure | null;
}

export type RecordsRequest =
  | { readonly op: "calls"; readonly filter: CallsFilter }
  | { readonly op: "runs"; readonly filter: RunsFilter }
  | { readonly op: "run"; readonly run: string }
  | {
      readonly op: "trace";
      readonly trace: string;
      readonly span?: string | undefined;
      readonly full?: boolean | undefined;
    }
  | {
      readonly op: "query";
      readonly sql: string;
      readonly params: ReadonlyArray<string | number | null>;
    }
  | {
      readonly op: "database";
      readonly sql: string;
      readonly params: ReadonlyArray<string | number | null>;
    }
  | { readonly op: "cancel"; readonly run: string }
  | { readonly op: "rerun"; readonly run: string }
  | { readonly op: "runJob"; readonly job: string }
  | { readonly op: "health"; readonly recheck?: boolean | undefined }
  | { readonly op: "note"; readonly row: Invocation }
  | {
      readonly op: "pageBuilt";
      readonly version: string;
      readonly build: string;
      readonly installMs: number;
      readonly buildMs: number;
      readonly files: number;
      readonly bytes: number;
      readonly warnings?: ReadonlyArray<string> | undefined;
      readonly builtIn?: true | undefined;
    }
  | { readonly op: "lost"; readonly error: string }
  | { readonly op: "undelivered"; readonly invocation: string; readonly status: number }
  | {
      readonly op: "answered";
      readonly invocation: string;
      readonly outcome: "ok" | "tool_error";
      readonly status: number;
      readonly durationMs: number;
    };

export interface RecordsHealth {
  readonly startFailure: StartFailure | null;
  readonly parked: number;
  readonly failedRecordWrites: number;
  readonly lastRecordWriteError: string | null;
  readonly lastRecordWriteErrorAt: number | null;
  readonly databaseFull?: DatabaseFullFact | null;
  readonly deploying?: string | null;
  readonly unknownMigrations?: {
    readonly build: string;
    readonly migrations: ReadonlyArray<readonly [id: number, name: string]>;
    readonly message: string;
    readonly at: number;
  } | null;
  readonly usage?: {
    readonly day: string;
    readonly measured: boolean;
    readonly cpuMs: number;
    readonly wallMs: number;
    readonly calls: number;
  };
  readonly trimmed?: {
    readonly bytes: number;
    readonly capBytes: number;
    readonly calls: number;
    readonly traces: number;
    readonly lastAt: number | null;
    readonly oldestCall: number | null;
    readonly oldestTrace: number | null;
    readonly runs: number;
    readonly oldestRun: number | null;
    readonly nothingLeftToTrim: boolean;
  };
}

type Route =
  | { readonly kind: "build" }
  | { readonly kind: "start" }
  | { readonly kind: "icon" }
  | { readonly kind: "addresses" }
  | {
      readonly kind:
        | "deploy"
        | "remove"
        | "give-back"
        | "touch"
        | "running"
        | "events"
        | "restart"
        | "check"
        | "profile"
        | "check-credential"
        | "records"
        | "changes"
        | "deployed"
        | "describe"
        | "admit"
        | "stop";
      readonly app: string;
    }
  | { readonly kind: "app"; readonly app: string; readonly rest: string };

const segment = /^[A-Za-z0-9_-]+$/u;

export const buildOwnerHeader = "x-executor-build-owner";
/** Asks for a build without the parts an app can go live without, which takes less memory. */
export const leanBuildHeader = "x-executor-build-lean";

export const HostPaths = {
  build: (build: string) => `/builds/${encodeURIComponent(build)}`,
  pageVendor: (file: string) => `/page-vendor/${file}`,
  vendor: (key: string) => `/vendor/${encodeURIComponent(key)}`,
  compile: "/build",
  start: "/start",
  icon: "/icon",
  addresses: "/addresses",
  deploy: (app: string) => `/apps/${app}/deploy`,
  remove: (app: string) => `/apps/${app}/remove`,
  giveBack: (app: string) => `/apps/${app}/give-back`,
  touch: (app: string) => `/apps/${app}/touch`,
  running: (app: string) => `/apps/${app}/running`,
  events: (app: string) => `/apps/${app}/events`,
  restart: (app: string) => `/apps/${app}/restart`,
  check: (app: string) => `/apps/${app}/check`,
  profile: (app: string) => `/apps/${app}/profile`,
  checkCredential: (app: string) => `/apps/${app}/check-credential`,
  records: (app: string) => `/apps/${app}/records`,
  changes: (app: string) => `/apps/${app}/changes`,
  deployed: (app: string) => `/apps/${app}/deployed`,
  describe: (app: string) => `/apps/${app}/describe`,
  admit: (app: string) => `/apps/${app}/admit`,
  stop: (app: string) => `/apps/${app}/stop`,
  app: (app: string, path: string) => `/app/${app}${path.startsWith("/") ? path : `/${path}`}`,
  parse: (pathname: string): Route | undefined => {
    if (pathname === "/build") return { kind: "build" };
    if (pathname === "/start") return { kind: "start" };
    if (pathname === "/icon") return { kind: "icon" };
    if (pathname === "/addresses") return { kind: "addresses" };
    const parts = pathname.split("/");
    if (parts[1] === "apps" && parts.length === 4 && segment.test(parts[2] ?? "")) {
      const app = parts[2] ?? "";
      const action = parts[3];
      if (
        action === "deploy" ||
        action === "remove" ||
        action === "give-back" ||
        action === "touch" ||
        action === "running" ||
        action === "events" ||
        action === "restart" ||
        action === "check" ||
        action === "profile" ||
        action === "check-credential" ||
        action === "records" ||
        action === "changes" ||
        action === "deployed" ||
        action === "describe" ||
        action === "admit" ||
        action === "stop"
      )
        return { kind: action, app };
      return undefined;
    }
    if (parts[1] === "app" && parts.length >= 3 && segment.test(parts[2] ?? "")) {
      return { kind: "app", app: parts[2] ?? "", rest: `/${parts.slice(3).join("/")}` };
    }
    return undefined;
  },
} as const;

export interface HostRestart {
  readonly at: number;
  readonly exitCode: number | null;
  readonly signal: string | null;
}

export const PLATFORM_STOP_HEADER = "x-executor-platform-stop";
export const HOST_FAILURE_HEADER = "x-executor-host-failure";
/** On a refusal the app host gave before handing the request to the app's code. */
export const NOT_RUN_HEADER = "x-executor-not-run";

export class AppHostFailed extends Error {
  override readonly name = "AppHostFailed";
}

export class AppHostUnanswered extends AppHostFailed {}

export type PlatformStopTag =
  | "CpuLimitExceeded"
  | "AppHostRestarted"
  | "FirstResponseTimeout"
  | "StoppedByPlatform"
  | "NotStarted"
  | "BegunElsewhere"
  | "AppStopped"
  /** No host gives it now: kept so records and answers stored before stateless apps still read. */
  | "SubrequestBudget"
  | "OrganizationNotNamed";

export interface PlatformStopReport {
  readonly tag: PlatformStopTag;
  readonly message: string;
  readonly action: string;
  readonly retryable: boolean;
}

const PLATFORM_RESET = "The platform reset the app host";

export const platformStops = {
  organizationNotNamed: (): PlatformStopReport => ({
    tag: "OrganizationNotNamed",
    message:
      "New-format apps are not available to this app's organisation, so the app is suspended and the call did not run. Its data and pending events are kept, and it runs again once its organisation is named.",
    action: "The call did not run.",
    retryable: false,
  }),
  appStopped: (reason: string): PlatformStopReport => ({
    tag: "AppStopped",
    message: `${reason} while this call ran, so the call was cut off before the app answered. It may have partly run.`,
    action: "The call may have partly run.",
    retryable: false,
  }),
  cpu: (limitMs: number | null): PlatformStopReport => ({
    tag: "CpuLimitExceeded",
    message: `The app's code used more CPU time than one call may${limitMs === null ? "" : ` (${limitMs} ms on this host)`}, so the platform stopped the call. The first heavy computation in a fresh copy of an app can cost several times more CPU than later ones.`,
    action: "The call may have acted before it was stopped.",
    retryable: false,
  }),
  restarted: (): PlatformStopReport => ({
    tag: "AppHostRestarted",
    message:
      "The app host restarted while this call was running, so the call was cut off. It may have partly run.",
    action: "The call was cut off and may have partly run.",
    retryable: false,
  }),
  answerLost: (status: number, ran: boolean): PlatformStopReport => ({
    tag: "AppHostRestarted",
    message: ran
      ? `The app ran this call and answered (HTTP ${status}), but the app host was replaced before the answer reached you, so it was not delivered.`
      : `The app answered this call (HTTP ${status}), but the app host was replaced before the answer reached you, so it was not delivered; the call may have run in full.`,
    action: "The call's answer was not delivered, and the call is not sent again.",
    retryable: false,
  }),
  notRecorded: (said: string): PlatformStopReport => ({
    tag: "NotStarted",
    message: `The app host could not write this call's record before handing it to the app, so it did not hand it over and the call did not run. Without that record a reset could not tell whether the call ran. The storage said: ${said}`,
    action: "The call did not run.",
    retryable: true,
  }),
  notStarted: (said: string): PlatformStopReport => ({
    tag: "NotStarted",
    message: `The app host was reset before this call reached the app's code, so the call did not run. The platform said: ${said}`,
    action: "The call did not run.",
    retryable: true,
  }),
  refused: (said: string): PlatformStopReport => ({
    tag: "NotStarted",
    message: `${said} For that reason the call did not run.`,
    action: "The call did not run.",
    retryable: false,
  }),
  versionChanged: (): PlatformStopReport => ({
    tag: "NotStarted",
    message:
      "The app changed version after Executor checked this call, so the call did not run; the version now serving may treat it differently.",
    action: "The call did not run.",
    retryable: true,
  }),
  begunElsewhere: (): PlatformStopReport => ({
    tag: "BegunElsewhere",
    message:
      "This call had already begun on the app host when it was sent again, so it was not run a second time; the answer of the run that began was not delivered.",
    action: "The call was not run a second time, and its first run's answer was not delivered.",
    retryable: false,
  }),
  platform: (seconds: number, limits: string, said: string): PlatformStopReport =>
    /\breset\b/iu.test(said)
      ? {
          tag: "StoppedByPlatform",
          message: `${PLATFORM_RESET} after ${seconds} s, before the call ended; this is not one of the call's limits. The platform said: ${said}`,
          action: "The call may have partly run; the reset was the platform's.",
          retryable: false,
        }
      : {
          tag: "StoppedByPlatform",
          message: `The platform stopped the app's code after ${seconds} s, before the call ended, and did not say which limit. The limits that apply to one call here: ${limits}. The platform said: ${said}`,
          action: "The call may have partly run.",
          retryable: false,
        },
  firstResponse: (message: string): PlatformStopReport => ({
    tag: "FirstResponseTimeout",
    message,
    action: "The app's first response did not arrive within its limit.",
    retryable: true,
  }),
};

export const platformStopOfTag = (tag: string, message: string): PlatformStopReport | undefined =>
  tag === "CpuLimitExceeded"
    ? { ...platformStops.cpu(null), message }
    : tag === "AppHostRestarted"
      ? { ...platformStops.restarted(), message }
      : tag === "FirstResponseTimeout"
        ? platformStops.firstResponse(message)
        : tag === "StoppedByPlatform"
          ? { ...platformStops.platform(0, "", ""), message }
          : tag === "NotStarted"
            ? { ...platformStops.notStarted(""), message }
            : tag === "BegunElsewhere"
              ? { ...platformStops.begunElsewhere(), message }
              : tag === "AppStopped"
                ? { ...platformStops.appStopped(""), message }
                : tag === "OrganizationNotNamed"
                  ? { ...platformStops.organizationNotNamed(), message }
                  : undefined;

/** Whether the app host, and not the app's own code, was what stopped. */
export const stoppedTheHost = ({ tag, message }: PlatformStopReport) =>
  tag === "AppHostRestarted" ||
  tag === "NotStarted" ||
  tag === "BegunElsewhere" ||
  tag === "OrganizationNotNamed" ||
  (tag === "StoppedByPlatform" && message.startsWith(PLATFORM_RESET));

export const platformStopFrame = (stop: PlatformStopReport) => `${stop.tag}\u0000${stop.message}`;

/**
 * A call the app answered (the app host sent its status) whose body then broke before its end:
 * the answer was lost on its way to the caller, as when the app host's instance is replaced.
 */
export class AnswerLost extends Error {
  override readonly name = "AnswerLost";
  readonly status: number;
  readonly invocation: string;
  constructor(status: number, invocation: string, cause: unknown) {
    super(
      `The app answered (HTTP ${status}), but the answer did not reach the caller: ${String(cause)}`,
    );
    this.status = status;
    this.invocation = invocation;
  }
}

export class PlatformStopped extends Error {
  override readonly name = "PlatformStopped";
  readonly stop: PlatformStopReport;
  constructor(stop: PlatformStopReport) {
    super(stop.message);
    this.stop = stop;
  }
}

export const APP_AUTHORIZATION_HEADER = "x-executor-app-authorization";

export const PINS_HEADER = "x-executor-pins";

export interface CallPins {
  readonly by: string;
  readonly accounts: ReadonlyArray<string>;
}

/** Set by the host's app address on a request whose Executor credential it withheld from the app. */
export const AUTHORIZATION_WITHHELD_HEADER = "x-executor-call-authorization-withheld";

export const AUTHORIZATION_WITHHELD_MESSAGE =
  "The request's Authorization header held an Executor credential, so Executor did not pass it to the app: the app answered as if no credential came. Send the app's own credential, not an Executor key or token.";

/**
 * Set by the app runtime on its response to the host when a call ended in a defect (a die or an
 * unexpected failure that the caller sees only as an internal error): base64url JSON
 * `{ name, message, place }`. The host keeps it on the call's record for managers and strips it,
 * so it never reaches the caller.
 */
export const APP_DEFECT_HEADER = "x-executor-app-defect";

export interface AppDefect {
  readonly name: string;
  readonly message: string;
  readonly place: string | null;
}

const DEFECT_MESSAGE_CHARS = 1_000;

export const APP_FAILURE_HEADER = "x-executor-app-failure";

export type AppFailure =
  | { readonly kind: "redacted"; readonly tag: string; readonly message: string }
  | { readonly kind: "unchecked" };

export const decodeAppFailure = (header: string | null): AppFailure | null => {
  if (header === null || header.length > 8_192) return null;
  try {
    const base64 = header.replaceAll("-", "+").replaceAll("_", "/");
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (value.unchecked === true) return { kind: "unchecked" };
    if (typeof value.tag !== "string" || typeof value.message !== "string") return null;
    return {
      kind: "redacted",
      tag: value.tag.slice(0, 200),
      message: value.message.slice(0, 1_000),
    };
  } catch {
    return null;
  }
};

export const appFailureOf = (headers: Headers): AppFailure | null =>
  headers.has(APP_FAILURE_HEADER)
    ? (decodeAppFailure(headers.get(APP_FAILURE_HEADER)) ?? { kind: "unchecked" })
    : null;

export const decodeAppDefect = (header: string | null): AppDefect | null => {
  if (header === null || header.length > 8_192) return null;
  try {
    const base64 = header.replaceAll("-", "+").replaceAll("_", "/");
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const value = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    if (typeof value.name !== "string" || typeof value.message !== "string") return null;
    return {
      name: value.name.slice(0, 200),
      message: value.message.slice(0, DEFECT_MESSAGE_CHARS),
      place: typeof value.place === "string" ? value.place.slice(0, 500) : null,
    };
  } catch {
    return null;
  }
};

/** The words a deploy says, on its migrate row and in its answer, when the source lacks migrations the database ran. */
export const unknownMigrationsMessage = (
  unknown: ReadonlyArray<readonly [id: number, name: string]>,
): string =>
  `This source lacks migrations this app's database has already run: ${unknown
    .map(([id, name]) => `${String(id).padStart(4, "0")}_${name}`)
    .join(
      ", ",
    )}. The database keeps the newer schema, so code written for the older one will fail. Keep every applied migration in the source.`;
