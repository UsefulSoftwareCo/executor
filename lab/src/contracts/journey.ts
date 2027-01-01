import { Schema, type Effect, type FileSystem, type Path, type Redacted, type Scope } from "effect";
import type { Page } from "playwright";
export type { Page } from "playwright";

export const journeyDefaults = {
  viewport: { width: 1280, height: 800 },
  locale: "en-US",
  timezoneId: "UTC",
  columns: 100,
  commandWithinSeconds: 120,
  actionWithinSeconds: 30,
  stepWithinSeconds: 60,
} as const;

const streamedHtmlNotYetPlaced = ':has(body > [id*="S:"], body > table[hidden] [id*="S:"])';
export const settledSelector = `html[data-hydrated][data-settling="0"]:not(${streamedHtmlNotYetPlaced})`;
export const hydratedSelector = "html[data-hydrated]";
export const hostNetworkChanged = "the host's network changed";
export const networkChangedDetail = (urls: ReadonlyArray<string>) =>
  `Chromium aborted ${urls.length} requests with net::ERR_NETWORK_CHANGED, so this run did not test the product: the host's network interfaces changed while the page loaded, which another workload on the host (a container starting or stopping) causes. The requests never reached the server. Run journeys in a private network namespace, where nothing else changes the interfaces.`;

export interface MemoryKills {
  readonly count: number;
  readonly suspected: number;
  readonly places: ReadonlyArray<string>;
  readonly lines: ReadonlyArray<string>;
}
export const memoryKilledDetail = (kills: MemoryKills) =>
  [
    `${
      kills.count === kills.suspected
        ? "A container of this journey ended the way a kill for lack of memory ends one, which Docker did not confirm"
        : `The kernel killed ${kills.count - kills.suspected === 1 ? "a process" : `${kills.count - kills.suspected} processes`} for lack of memory while this journey ran`
    }, so this run has no verdict on the product: nothing here says which process it was, so every journey it covers has no verdict, whether it passed or failed. Run fewer workers, or on a machine with more memory.`,
    ...kills.places.map((place) => `killed: ${place}`),
    ...(kills.lines.length === 0
      ? ["The kernel log is not readable here or names none of these kills."]
      : kills.lines.map((line) => `kernel: ${line}`)),
  ].join("\n");

export const evidenceFiles = {
  checkpoints: "checkpoints",
  video: "video.webm",
  trace: "trace.zip",
  transcript: "transcript.txt",
  commands: "commands.json",
  steps: "steps.txt",
  stepWaits: "step-waits.json",
  result: "result.json",
} as const;

export const evidenceSubdirectory = "after";

export const JourneyResult = Schema.Struct({
  journey: Schema.String,
  commit: Schema.String,
  status: Schema.Literals(["passed", "failed"]),
  detail: Schema.optionalKey(Schema.String),
  durationMs: Schema.Number,
  startedAtMs: Schema.optionalKey(Schema.Number),
  timeScale: Schema.optionalKey(Schema.Number),
  checkpoints: Schema.Array(Schema.String),
  failure: Schema.optionalKey(
    Schema.Struct({
      at: Schema.String,
      kind: Schema.Literals(["tree", "transcript", "assertion", "step", "environment", "other"]),
    }),
  ),
  abortedForNetworkChange: Schema.optionalKey(Schema.Number),
  killedForMemory: Schema.optionalKey(Schema.Number),
});
export type JourneyResult = typeof JourneyResult.Type;

export class JourneyStepFailed extends Schema.TaggedError<JourneyStepFailed>()(
  "JourneyStepFailed",
  {
    surface: Schema.Literals(["browser", "cli", "mcp", "api", "desktop"]),
    step: Schema.String,
    detail: Schema.String,
  },
) {
  override get message() {
    return `${this.surface} step "${this.step}" failed: ${this.detail}`;
  }
}

export class BrowserEgressDenied extends Schema.TaggedError<BrowserEgressDenied>()(
  "BrowserEgressDenied",
  { urls: Schema.Array(Schema.String) },
) {
  override get message() {
    return `The browser tried to reach outside loopback: ${this.urls.join(", ")}. Journeys reach only the Local instance.`;
  }
}

export interface Stamp {
  readonly commit: string;
  readonly dirty: boolean;
  readonly journey: string;
}

export interface Checkpoint {
  readonly id: string;
  readonly behavior: string;
  readonly tree: string;
}

export type PageOpened =
  | { readonly kind: "loaded"; readonly status: number }
  | { readonly kind: "handed"; readonly url: string };

export interface BrowserDriver {
  readonly page: Page;
  readonly open: (step: string, url: string) => Effect.Effect<PageOpened, JourneyStepFailed>;
  readonly followTab: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
  readonly read: <A>(
    step: string,
    action: (page: Page) => Promise<A>,
  ) => Effect.Effect<A, JourneyStepFailed>;
  readonly actWhileLoading: (
    step: string,
    because: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
  readonly readWhileLoading: <A>(
    step: string,
    because: string,
    action: (page: Page) => Promise<A>,
  ) => Effect.Effect<A, JourneyStepFailed>;
  readonly signIn: (link: Redacted.Redacted<string>) => Effect.Effect<void, JourneyStepFailed>;
  readonly settled: Effect.Effect<void, JourneyStepFailed>;
  readonly networkChanged: Effect.Effect<ReadonlyArray<string>>;
  readonly checkpoint: (
    id: string,
    behavior: string,
    unordered?: string,
  ) => Effect.Effect<Checkpoint, JourneyStepFailed>;
}

export interface CliResult {
  readonly command: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly rawStdout: string;
  readonly durationMs: number;
  readonly stopped: boolean;
}

export const CommandRecord = Schema.Struct({
  command: Schema.String,
  exitCode: Schema.Number,
  durationMs: Schema.Number,
  stopped: Schema.Boolean,
});
export type CommandRecord = typeof CommandRecord.Type;

export interface CliRunOptions {
  readonly host?: "instance" | "none";
  readonly unorderedBy?: string;
  readonly unsettled?: string;
  readonly port?: "any" | "setting";
  readonly environment?: Readonly<Record<string, string>>;
  readonly executable?: string;
  readonly masked?: ReadonlyArray<{
    readonly text: string;
    readonly as: string;
    readonly because: string;
  }>;
}

export interface GitRunOptions {
  readonly in?: string;
  readonly masked?: CliRunOptions["masked"];
}

export interface CliStartOptions extends CliRunOptions {
  readonly stderr?: "shown" | "log";
}

export interface RunningCommand {
  readonly stdoutUntil: (text: string) => Effect.Effect<string, JourneyStepFailed>;
  readonly stderrUntil: (
    pattern: RegExp,
  ) => Effect.Effect<RegExpMatchArray | undefined, JourneyStepFailed>;
  readonly stderrSoFar: Effect.Effect<string>;
  readonly stderrEnded: Effect.Effect<void>;
  readonly result: Effect.Effect<CliResult, JourneyStepFailed>;
  readonly stop: Effect.Effect<CliResult, JourneyStepFailed>;
}

export interface StdioAgentResult {
  readonly connected: boolean;
  readonly exitCode: number;
  readonly stderr: string;
}

export interface StdioAgent {
  readonly connected: boolean;
  readonly tools: Effect.Effect<ReadonlyArray<string>, JourneyStepFailed>;
  readonly call: (
    tool: string,
    input: Record<string, unknown>,
  ) => Effect.Effect<McpCall, JourneyStepFailed>;
  readonly close: Effect.Effect<StdioAgentResult, JourneyStepFailed>;
}

export interface CliDriver {
  readonly run: (
    args: ReadonlyArray<string>,
    options?: CliRunOptions,
  ) => Effect.Effect<CliResult, JourneyStepFailed>;
  readonly start: (
    args: ReadonlyArray<string>,
    options?: CliStartOptions,
  ) => Effect.Effect<RunningCommand, JourneyStepFailed>;
  readonly git: (
    args: ReadonlyArray<string>,
    options?: GitRunOptions,
  ) => Effect.Effect<CliResult, JourneyStepFailed>;
  readonly json: (result: CliResult) => Effect.Effect<unknown, JourneyStepFailed>;
  readonly mcp: (
    args: ReadonlyArray<string>,
    options?: CliRunOptions,
  ) => Effect.Effect<StdioAgent, JourneyStepFailed>;
  readonly forgetSignIns: (host: string) => Effect.Effect<void>;
  readonly directory: string;
  readonly transcript: Effect.Effect<string>;
  readonly browserLaunches: Effect.Effect<ReadonlyArray<string>>;
}

export const ServiceRegistration = Schema.Struct({
  url: Schema.String,
  pid: Schema.Number,
  group: Schema.optional(Schema.Boolean),
});
export type ServiceRegistration = typeof ServiceRegistration.Type;

export interface ServiceHandle {
  readonly dataDirectory: string;
  readonly registration: Effect.Effect<ServiceRegistration, JourneyStepFailed>;
  readonly apiKey: Effect.Effect<Redacted.Redacted<string>, JourneyStepFailed>;
}

export interface McpCall {
  readonly tool: string;
  readonly input: Record<string, unknown>;
  readonly elicitations: ReadonlyArray<string>;
  readonly isError: boolean;
  readonly result: unknown;
  readonly raw: unknown;
}

export const agentApprovalModes = ["model", "browser", "native"] as const;
export type AgentApprovalMode = (typeof agentApprovalModes)[number];

export type ElicitationAnswer =
  | { readonly action: "accept"; readonly content?: Readonly<Record<string, unknown>> }
  | { readonly action: "decline" }
  | { readonly action: "cancel" };

export interface McpCallOptions {
  readonly elicitation?: ElicitationAnswer;
  readonly unsettled?: { readonly field: string; readonly because: string };
}

export interface McpDriver {
  readonly instructions: string | undefined;
  readonly mode: AgentApprovalMode;
  readonly tools: Effect.Effect<ReadonlyArray<string>, JourneyStepFailed>;
  readonly call: (
    tool: string,
    input: Record<string, unknown>,
    options?: McpCallOptions,
  ) => Effect.Effect<McpCall, JourneyStepFailed>;
  readonly transcript: Effect.Effect<string>;
}

export type OAuthAgentReturn =
  | { readonly kind: "code"; readonly code: string }
  | { readonly kind: "refused"; readonly error: string };

export interface OAuthAgentToken {
  readonly credential: ApiCredential;
  readonly clientId: string;
}

export interface OAuthAgent {
  readonly authorizationUrl: (resourceUrl?: string) => Effect.Effect<string, JourneyStepFailed>;
  readonly returned: Effect.Effect<OAuthAgentReturn, JourneyStepFailed>;
  readonly token: Effect.Effect<OAuthAgentToken, JourneyStepFailed>;
  readonly connect: Effect.Effect<
    McpDriver,
    JourneyStepFailed,
    Scope.Scope | FileSystem.FileSystem | Path.Path
  >;
  readonly unauthorized: Effect.Effect<number, JourneyStepFailed>;
}

export const apiMethods = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
export type ApiMethod = (typeof apiMethods)[number];

export interface ApiCredential {
  readonly label: string;
  readonly value: Redacted.Redacted<string>;
  readonly scheme?: "bearer" | "cookie";
}

export interface ApiShaping {
  readonly unorderedBy?: { readonly key: string; readonly at?: string };
  readonly unsettled?: ReadonlyArray<{ readonly field: string; readonly because: string }>;
  readonly redacted?: ReadonlyArray<{ readonly field: string; readonly because: string }>;
  readonly opaqueIds?: ReadonlyArray<{ readonly field: string; readonly because: string }>;
  readonly leftOut?: ReadonlyArray<ApiLeftOut>;
}

export interface ApiLeftOut {
  readonly label: string;
  readonly at?: string;
  readonly matches: (item: unknown, answer: unknown) => boolean;
  readonly because: string;
}

export interface ApiRequestOptions extends ApiShaping {
  readonly body?: unknown;
  readonly text?: string;
  readonly credential?: "journey" | "none" | ApiCredential;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface ApiResponse {
  readonly request: string;
  readonly status: number;
  readonly text: string;
  readonly body: unknown;
}

export const apiHosts = ["local", "cloud", "self-host"] as const;
export type ApiHost = (typeof apiHosts)[number];

export interface ApiDriver {
  readonly host: ApiHost;
  readonly url: string;
  readonly base: string;
  readonly request: (
    method: ApiMethod,
    path: string,
    options?: ApiRequestOptions,
  ) => Effect.Effect<ApiResponse, JourneyStepFailed>;
  readonly transcript: Effect.Effect<string>;
}
