import type { NativeAnswer, NativeApps, NativeListing, NativePageRead } from "@executor-js/mcp";
import {
  Cause,
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Exit,
  Option,
  Predicate,
  Schedule,
  Schema,
} from "effect";
import {
  AnswerLost,
  AppHostFailed,
  NOT_RUN_HEADER,
  PlatformStopped,
  type PlatformStopReport,
  platformStops,
  stoppedTheHost,
  type CallPins,
} from "../contracts/host-api.ts";
import {
  type AppOnly,
  AskedAccounts,
  CurrentCallerSession,
  AcceptedAutomatically,
  CurrentMcpCall,
  ToolAsked,
  defaultMcpRuntimeLimits,
  ElicitationRequestId,
  executorClientCapabilities,
  failureReference,
  type LostQuestion,
  type McpBackend,
  type McpCallOrigin,
  type PerTool,
  type SkillsUnavailable,
  visibleToModel,
  nativePageNotFound,
} from "@executor-js/mcp";
import {
  AppEvaluationFailed,
  AppFailure,
  AppId,
  AppSkillName,
  AppSkillNotFound,
  appFailureText,
  ApprovalRequestId,
  Cursor,
  defaultToolApprovalLimits,
  ElicitationFailed,
  type Json,
  type OwnerId,
  SourceFilePath,
  StorageError,
  ToolCallFailed,
  ToolCallKindObserved,
  ToolName,
  ToolNotFound,
  VersionId,
  type App,
  type AppSkillBundle,
  type AppSkillCatalog,
  type AppSkillDocument,
  type ChooseSkillPage,
  type SkillPage,
  type Executor,
  invocationAccounts,
  type Tool,
  type ToolCallResult,
  type ToolPending,
  type ToolResumeResult,
  AppNotFound,
  approvalAfterAnswer,
  type ToolInvocationOptions,
  type ToolSearchListing,
  ToolApprovalIssuer,
  newFormatFailure,
  noteDeploymentsUnread,
} from "@executor-js/sdk/core";
import type { CallerIdentity } from "../../../apps-next/src/contract.ts";
import {
  noAccounts,
  type ControlPlane,
  type MemberList,
  MemberListTooLarge,
  ListingFailed,
  withCommandHint,
} from "./control-plane.ts";
import { AppsHostUnavailable } from "../contracts/errors.ts";
import { skillCatalogLimits } from "../contracts/limits.ts";
import { storedToolOf, type ListedTool } from "./member-list.ts";

const deployingState = {
  reason: "deploying",
  message:
    "A new version of this app is being deployed, or is live and not yet recorded. Its tools are listed again once it is.",
};

const notServing = (state: { readonly reason: string; readonly message: string }) =>
  state.reason === "deploying"
    ? state.message
    : state.reason === "listing-failed"
      ? `The app's live version is running, but its tools could not be listed: ${state.message} Executor lists them again on the next use.`
      : state.reason === "start-failed"
        ? `The app's live version could not start: ${state.message}`
        : `The app is waiting for setup: ${state.message}`;

const sizeOf = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.ceil(bytes / 1024).toLocaleString("en")} KB`;
import {
  RequestDeployments,
  RequestListedIds,
  RequestPageTools,
  type RequestListing,
} from "./request-deployments.ts";
import {
  declaresNone,
  type ActiveDeployment,
  type McpTool,
  type QuestionResend,
  type Serves,
  type StoredQuestion,
  type StoredSkill,
} from "./storage.ts";
import { appListOf, appsHostPlane } from "./executor.ts";
import { declaredEventTypes } from "./events-sink.ts";
import { sha256Hex } from "./settings-cipher.ts";
import { relayedEvents } from "./relayed-events.ts";
import {
  inNameOrder,
  servedSkills,
  skillsRevision,
  usableSkills,
  type CatalogSkill,
  type ServedSkill,
} from "./served-skills.ts";

const toolOf = (deployment: ActiveDeployment, tool: McpTool): Tool & PerTool & AppOnly => ({
  name: ToolName.make(tool.name),
  description: tool.description,
  inputSchema: tool.inputSchema,
  ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
  ...(tool.title === undefined ? {} : { title: tool.title }),
  readOnly: tool.readOnly,
  app: AppId.make(deployment.app),
  version: VersionId.make(deployment.id),
  ...(tool.perTool === true ? { perTool: true as const } : {}),
  ...(visibleToModel(tool.ui) ? {} : { appOnly: true as const }),
});

interface Place {
  readonly name: string;
  readonly nth: number;
}
const inPlaceOrder = (a: Place, b: Place) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : a.nth - b.nth;

const ownCursor = /^[ -}][ -~]*$/;
const placeCursor = /^~(\d+)~((?:[^~]|~[0-9a-f]{4})*)$/;

const cursorOf = ({ name, nth }: Place, listed: ReadonlyMap<string, number>) => {
  if (nth === 0 && ownCursor.test(name)) return Cursor.make(name);
  const escaped = name.replace(
    /[^ -}]/g,
    (unit) => `~${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  const unlisted = (count: string): Cursor => {
    const cursor = `~${count}~${escaped}`;
    return listed.has(cursor) ? unlisted(`0${count}`) : Cursor.make(cursor);
  };
  return unlisted(String(nth));
};

const placeOf = (cursor: Cursor, listed: ReadonlyMap<string, number>): Place => {
  const [, count, escaped] = (listed.has(cursor) ? null : placeCursor.exec(cursor)) ?? [];
  return count === undefined || escaped === undefined
    ? { name: cursor, nth: 0 }
    : {
        name: escaped.replace(/~([0-9a-f]{4})/g, (_, unit: string) =>
          String.fromCharCode(Number.parseInt(unit, 16)),
        ),
        nth: Number(count),
      };
};

const pageOfTools = (
  tools: ReadonlyArray<McpTool>,
  { limit, cursor }: { readonly limit?: number | undefined; readonly cursor?: Cursor | undefined },
): { readonly tools: ReadonlyArray<McpTool>; readonly next?: Cursor } => {
  if (cursor === undefined && (limit === undefined || tools.length <= limit)) return { tools };
  const listed = new Map<string, number>();
  const placed = tools.map((tool) => {
    const nth = listed.get(tool.name) ?? 0;
    listed.set(tool.name, nth + 1);
    return { tool, name: tool.name, nth };
  });
  const after = cursor === undefined ? undefined : placeOf(cursor, listed);
  const left = placed
    .filter((place) => after === undefined || inPlaceOrder(place, after) > 0)
    .sort(inPlaceOrder);
  const page = left.slice(0, limit);
  const last = page.at(-1);
  return {
    tools: page.map(({ tool }) => tool),
    ...(last !== undefined && left.length > page.length ? { next: cursorOf(last, listed) } : {}),
  };
};

const toolsSkill = (instructions: string): StoredSkill => ({
  name: "tools",
  description: "How to use this app's tools.",
  files: {
    "SKILL.md": `---\nname: tools\ndescription: How to use this app's tools.\n---\n\n${instructions}\n`,
  },
});

type SkillFiles =
  | "none"
  | "all"
  | { readonly skill: string; readonly file: string }
  | { readonly choose: ChooseSkillPage };

const decodePage = Schema.decodeUnknownOption(
  Schema.Struct({
    contents: Schema.Array(
      Schema.Struct({
        uri: Schema.String,
        mimeType: Schema.optionalKey(Schema.String),
        text: Schema.optionalKey(Schema.String),
        blob: Schema.optionalKey(Schema.String),
        _meta: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
      }),
    ),
  }),
);

const replacementsLogged = new Set<string>();

const sha256 = (text: string) =>
  Effect.promise(async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  });

const base64 = (bytes: Uint8Array) => {
  let text = "";
  for (let start = 0; start < bytes.length; start += 0x8000)
    text += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return btoa(text);
};

const asJson = (value: unknown): unknown =>
  value instanceof Uint8Array
    ? base64(value)
    : Array.isArray(value)
      ? value.map(asJson)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(Object.entries(value).map(([key, field]) => [key, asJson(field)]))
        : value;

const objectOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const readJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const parseJson = (text: string): unknown => Option.getOrUndefined(readJson(text));

const callValue = (result: {
  readonly structuredContent?: unknown;
  readonly content: ReadonlyArray<unknown>;
  readonly _meta?: unknown;
}) => {
  const textOf = (part: unknown) => {
    const block = objectOf(part);
    return block?.type === "text" && typeof block.text === "string" ? block.text : undefined;
  };
  const texts = result.content.flatMap((part) => {
    const text = textOf(part);
    return text === undefined ? [] : [text];
  });
  const structured = result.structuredContent;
  const written = structured === undefined ? undefined : JSON.stringify(structured);
  const repeatsStructured = (text: string) => {
    if (text === written) return true;
    const parsed = readJson(text);
    return Option.isSome(parsed) && JSON.stringify(parsed.value) === written;
  };
  const value = structured !== undefined ? structured : texts.length === 1 ? texts[0] : texts;
  const other = result.content
    .filter((part) => {
      const text = textOf(part);
      return text === undefined || (structured !== undefined && !repeatsStructured(text));
    })
    .map(asJson);
  const meta = Object.fromEntries(
    Object.entries(
      typeof result._meta === "object" && result._meta !== null ? result._meta : {},
    ).filter(([key]) => !key.startsWith("io.modelcontextprotocol/")),
  );
  if (other.length === 0 && Object.keys(meta).length === 0) return value;
  return {
    value,
    ...(other.length === 0 ? {} : { content: other }),
    ...(Object.keys(meta).length === 0 ? {} : { _meta: meta }),
  };
};

const JsonValue = Schema.Json;

const MAX_QUESTION_ROUNDS = 8;
const DEPLOYED_AGAIN =
  "The app was deployed again while the question waited, so the call was not sent again.";
const QUESTION_TTL_MS = 24 * 60 * 60_000;
const APPROVAL_WAIT = Duration.seconds(5);
const MAX_DECIDED_REVISION_LENGTH = 128;
const canAsk = {
  _meta: { "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } },
};

interface SavedAnswer {
  readonly id: string;
  readonly response: unknown;
}
interface AnsweredRound extends Pick<
  QuestionResend,
  "deployment" | "requestState" | "answers" | "pins"
> {}
interface Resent {
  readonly via: string;
  readonly notStarted: boolean;
}
interface Answered {
  readonly readOnly: boolean;
  readonly resent?: Resent;
  readonly saved?: SavedAnswer;
  readonly round?: AnsweredRound;
  readonly approved?: QuestionResend["approved"];
  readonly approvedNow?: true;
}
const tagOf = (error: unknown) => (error as { readonly _tag?: unknown } | null)?._tag;
const answeredIn = (caller: unknown) =>
  objectOf(objectOf(caller)?.["answered"]) as
    | (Pick<Answered, "saved" | "round"> & { readonly readOnly?: boolean } & {
        readonly links: ReadonlyArray<string>;
        readonly definition: string;
      })
    | undefined;
const ResumingQuestion = Context.Reference<Answered | undefined>(
  "@executor-js/apps-host/ResumingQuestion",
  { defaultValue: () => undefined },
);

interface InputRequired {
  readonly inputRequests: Readonly<
    Record<string, { readonly method: string; readonly params: unknown }>
  >;
  readonly requestState: string | undefined;
}

type McpCallResult = {
  readonly structuredContent?: unknown;
  readonly content: ReadonlyArray<unknown>;
  readonly _meta?: unknown;
  readonly isError?: boolean | undefined;
};

type Form = Parameters<NonNullable<ToolInvocationOptions["elicitation"]>>[0];

type LinkedPins = CallPins & { readonly links: ReadonlyArray<string> };

const pinsKey = (pins: unknown) => {
  const read = objectOf(pins);
  const accounts = Array.isArray(read?.["accounts"])
    ? read["accounts"].filter((account): account is string => typeof account === "string")
    : [];
  return accounts.length === 0
    ? ""
    : JSON.stringify([String(read?.["by"] ?? ""), accounts, read?.["links"] ?? null]);
};

const formOf = (params: unknown): Form | undefined => {
  const form = objectOf(params);
  if (
    form === undefined ||
    (form.mode !== undefined && form.mode !== "form") ||
    typeof form.message !== "string" ||
    objectOf(form.requestedSchema) === undefined
  )
    return undefined;
  return { ...form, mode: "form" } as unknown as Form;
};

const inputRequiredOf = (message: unknown): InputRequired | undefined => {
  const result = objectOf(objectOf(message)?.result);
  if (result?.resultType !== "input_required") return undefined;
  const requests = objectOf(result.inputRequests) ?? {};
  const inputRequests: Record<string, { readonly method: string; readonly params: unknown }> = {};
  for (const [key, value] of Object.entries(requests)) {
    const request = objectOf(value);
    if (typeof request?.method === "string")
      inputRequests[key] = { method: request.method, params: request.params };
  }
  return {
    inputRequests,
    requestState: typeof result.requestState === "string" ? result.requestState : undefined,
  };
};

const routingHeader = (value: string) =>
  /^[\t\x20-\x7e]*$/u.test(value)
    ? value
    : `=?base64?${Buffer.from(value, "utf8").toString("base64")}?=`;

const APP_LISTING_WAIT = Duration.seconds(30);
const APP_ANSWER_WAIT = Duration.minutes(5);
const APP_LISTING_PAGES = 100;

type AnswerKind =
  | "page"
  | "resource"
  | "prompt"
  | "list"
  | "completion"
  | "description"
  | "approval"
  | "other";
const answerKinds: Readonly<Record<string, AnswerKind>> = {
  "resources/read": "resource",
  "prompts/get": "prompt",
  "resources/list": "list",
  "resources/templates/list": "list",
  "prompts/list": "list",
  "completion/complete": "completion",
  "executor/describe": "description",
  "executor/approval": "approval",
};

interface AnswerRead {
  bytes?: number;
  text: string;
  failed: string;
  notServing?: boolean;
}
const readAnswer = async (answered: Response, read: AnswerRead) => {
  if (answered.bodyUsed) throw new TypeError("The app's answer was already read");
  read.bytes = 0;
  const counted = answered.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform: (chunk, controller) => {
        read.bytes = (read.bytes ?? 0) + chunk.byteLength;
        controller.enqueue(chunk);
      },
    }),
  );
  read.text = await new Response(counted).text();
  read.notServing = answered.status === 404 && answered.headers.has(NOT_RUN_HEADER);
  return answered.ok;
};

const unansweredBecause = (cause: unknown) => {
  if (cause instanceof AppHostFailed) return "host-failed";
  if (!(cause instanceof PlatformStopped)) return "unreachable";
  if (cause.stop.tag === "FirstResponseTimeout") return "timed-out";
  return stoppedTheHost(cause.stop) ? "host-failed" : "unreachable";
};

const unanswerableRequest = (method: string) =>
  method === "sampling/createMessage"
    ? "The tool asked Executor to run a language model for it (sampling/createMessage), which Executor does not offer. Change the tool to work without sampling."
    : method === "roots/list"
      ? "The tool asked for the caller's filesystem roots (roots/list), which Executor does not have. Change the tool to take the paths it needs as input."
      : `The tool asked for ${method}, which Executor cannot answer: it answers only questions to the person (elicitation/create with a form).`;

export class AppAskFailed extends Data.TaggedError("AppAskFailed")<{
  readonly method: string;
  readonly reason:
    | "no-server"
    | "no-resource"
    | "host-failed"
    | "unreachable"
    | "timed-out"
    | "unreadable"
    | "app-error";
  readonly code?: number;
  readonly message: string;
}> {}

type Outcome = Pick<
  ConstructorParameters<typeof ToolCallFailed>[0],
  "reason" | "mayHaveWritten" | "stopped"
>;

const mayHaveChanged = (tool: Pick<McpTool, "readOnly">) =>
  tool.readOnly ? {} : { mayHaveWritten: true as const };

interface Progress {
  tool: Pick<McpTool, "readOnly">;
  ranBefore: boolean;
}

const failedAfter =
  (progress: Progress) =>
  <E>(error: E) =>
    !progress.ranBefore || progress.tool.readOnly
      ? error
      : Schema.is(StorageError)(error)
        ? new StorageError({ mayHaveWritten: true })
        : Schema.is(ToolNotFound)(error)
          ? new ToolNotFound({
              app: error.app,
              version: error.version,
              tool: error.tool,
              mayHaveWritten: true,
            })
          : error;

const restOfCall = (reason: string) =>
  reason
    .replace("before this call reached", "before the rest of this call reached")
    .replace("the call did not run", "the rest of the call did not run");

const notReached = ({ tool, ranBefore }: Progress, reason: string, retryable: boolean): Outcome =>
  ranBefore
    ? {
        reason: `${restOfCall(reason)} An earlier part of this call had already reached the app.`,
        ...mayHaveChanged(tool),
      }
    : {
        reason,
        stopped: { tag: "NotStarted", message: reason, action: "The call did not run.", retryable },
      };

export const stoppedCall = (
  stop: PlatformStopReport,
  progress: Progress,
  firstSend: boolean,
): "resend" | Outcome => {
  if (stop.tag === "StoppedByPlatform" && progress.tool.readOnly && firstSend) return "resend";
  if (stop.tag === "NotStarted" || stop.tag === "OrganizationNotNamed")
    return notReached(progress, stop.message, stop.retryable);
  if (stop.tag === "AppStopped") return { reason: stop.message, ...mayHaveChanged(progress.tool) };
  return {
    reason: stop.message,
    stopped: { ...stop, tag: stop.tag },
    ...mayHaveChanged(progress.tool),
  };
};

export const askFirst = (tool: McpTool) => !tool.readOnly;

const scalar = (value: unknown): value is string | number | boolean | null =>
  value === null || ["string", "number", "boolean"].includes(typeof value);

const INTERNAL_TOOL_ERROR = "Tool execution failed due to an internal server error.";

const declaredFailureOf = (result: McpCallResult, failure: AppFailure) => {
  const text = result.content
    .flatMap((part) => {
      const block = objectOf(part);
      return block?.type === "text" && typeof block.text === "string" ? [block.text] : [];
    })
    .join("\n");
  if (text.trim() === INTERNAL_TOOL_ERROR) return undefined;
  const parsed = (() => {
    if (result.structuredContent !== undefined) return objectOf(result.structuredContent);
    try {
      return objectOf(JSON.parse(text));
    } catch {
      return undefined;
    }
  })();
  const status =
    typeof parsed?.status === "number" && parsed.status >= 400 && parsed.status <= 599
      ? Math.trunc(parsed.status)
      : 422;
  const details = Object.entries(failure.fields ?? {})
    .map(([name, value]) => `${name}: ${JSON.stringify(value)}`)
    .join("; ");
  const message = `${failure.errorName === "Error" ? "" : `${failure.errorName}: `}${
    failure.message === "declared by the tool" ? "the tool refused the call" : failure.message
  }${details === "" ? "" : ` (${details})`}`.slice(0, 4_000);
  const code = (failure.errorName === "Error" ? "ToolFailed" : failure.errorName).slice(0, 128);
  return {
    code,
    status,
    message: message === "" ? code : message,
  };
};

const REASON_META = "io.executor/reason";

const statedReason = (result: McpCallResult, invocation: string) => {
  const stated = objectOf(objectOf(result._meta)?.[REASON_META]);
  const message = stated?.invocation === invocation ? stated.message : undefined;
  return typeof message === "string" && message.trim() !== "" ? message : undefined;
};

const appFailureOf = (result: McpCallResult, invocation: string): AppFailure => {
  const text = result.content
    .flatMap((part) => {
      const block = objectOf(part);
      return block?.type === "text" && typeof block.text === "string" ? [block.text] : [];
    })
    .join("\n");
  const parsed = (() => {
    if (result.structuredContent !== undefined) return objectOf(result.structuredContent);
    try {
      return objectOf(JSON.parse(text));
    } catch {
      return undefined;
    }
  })();
  const fields = Object.fromEntries(
    Object.entries(parsed ?? {}).filter(
      ([name, value]) => name !== "_tag" && name !== "message" && scalar(value),
    ),
  );
  const candidate = {
    source: "app" as const,
    errorName:
      typeof parsed?._tag === "string" ? parsed._tag : parsed === undefined ? "Error" : "Failure",
    message: (typeof parsed?.message === "string"
      ? parsed.message
      : typeof parsed?._tag === "string"
        ? "declared by the tool"
        : text.trim() === INTERNAL_TOOL_ERROR
          ? (statedReason(result, invocation) ?? text)
          : text
    ).slice(0, 2_000),
    ...(Object.keys(fields).length === 0 ? {} : { fields }),
  };
  return Schema.decodeUnknownOption(AppFailure)(candidate).pipe(
    Option.getOrElse(
      (): AppFailure =>
        ({ source: "app", errorName: "Error", message: candidate.message }) as AppFailure,
    ),
  );
};

export const toolErrorOf = (result: McpCallResult, readOnly: boolean, invocation: string) => {
  const failure = appFailureOf(result, invocation);
  const declared = declaredFailureOf(result, failure);
  return {
    reason: declared === undefined ? appFailureText(failure) : declared.message,
    failure,
    ...(declared === undefined ? {} : { response: declared }),
    ...mayHaveChanged({ readOnly }),
  };
};

const hintedError = (error: ReturnType<typeof toolErrorOf>, hint: string | undefined) => {
  if (hint === undefined) return error;
  const hinted = (text: string) => withCommandHint(text.slice(0, 4_000 - hint.length - 2), hint);
  return {
    ...error,
    reason: hinted(error.reason),
    ...(error.response === undefined
      ? {}
      : { response: { ...error.response, message: hinted(error.response.message) } }),
  };
};

const approvalInvocation = (
  deployment: Pick<ActiveDeployment, "app" | "owner" | "id">,
  tool: Pick<McpTool, "name" | "readOnly">,
  input: unknown,
) => ({
  app: AppId.make(deployment.app),
  owner: deployment.owner as OwnerId,
  version: VersionId.make(deployment.id),
  tool: ToolName.make(tool.name),
  kind: tool.readOnly ? ("query" as const) : ("mutation" as const),
  input: input as Json,
  accounts: { app: {}, user: {} },
});

export const newFormatApproval = (executor: Executor, requestId: string) =>
  Effect.gen(function* () {
    const plane = appsHostPlane(executor);
    if (plane === undefined) return undefined;
    const stored = yield* plane.approvals.read(requestId);
    if (stored === undefined) return undefined;
    const deployment = yield* plane.active(stored.app);
    if (deployment === undefined || deployment.id !== stored.deployment) return undefined;
    const tool = (yield* plane.tool(deployment, stored.tool)) ?? {
      name: stored.tool,
      readOnly: false,
    };
    return {
      invocation: approvalInvocation(deployment, tool, stored.input),
      expiresAt: new Date(String(stored.expires_at)).getTime(),
      ...(stored.issuer === null ? {} : { issuer: ToolApprovalIssuer.make(stored.issuer) }),
    };
  });

const foundIn = <A>(
  error: unknown,
  pick: (value: object) => A | undefined,
  depth = 0,
  seen = new Set<unknown>(),
): A | undefined => {
  if (depth > 8 || typeof error !== "object" || error === null || seen.has(error)) return undefined;
  seen.add(error);
  const picked = pick(error);
  if (picked !== undefined) return picked;
  const record = error as Record<string, unknown> & { readonly cause?: unknown };
  for (const value of [record.cause, ...Object.values(record)]) {
    const found = foundIn(value, pick, depth + 1, seen);
    if (found !== undefined) return found;
  }
  return undefined;
};

const hostFailureIn = (error: unknown) =>
  foundIn(error, (value) => (value instanceof AppHostFailed ? value.message : undefined));

const platformStopIn = (error: unknown) =>
  foundIn(error, (value) => (value instanceof PlatformStopped ? value.stop : undefined));

const answerLostIn = (error: unknown) =>
  foundIn(error, (value) => (value instanceof AnswerLost ? value : undefined));

type BackendMethod = (...args: ReadonlyArray<unknown>) => unknown;

const withOwnLookups =
  (looked: Map<string, ActiveDeployment | undefined>) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.flatMap(RequestDeployments, (outer) =>
      outer === undefined ? Effect.provideService(effect, RequestDeployments, looked) : effect,
    );

const withRequestDeployments = <B extends object>(
  backend: B,
  looked: Map<string, ActiveDeployment | undefined>,
): B =>
  Object.fromEntries(
    Object.entries(backend).map(([name, method]) => [
      name,
      typeof method === "function"
        ? (...args: ReadonlyArray<unknown>) => {
            const result = (method as BackendMethod)(...args);
            return Effect.isEffect(result) ? withOwnLookups(looked)(result) : result;
          }
        : method,
    ]),
  ) as B;

class DeployUnderWay extends Data.TaggedError("DeployUnderWay") {}

export const appsHostBackend = <E extends Error>(
  executor: Executor,
  given: McpBackend<E>,
  options: {
    readonly restrict: (backend: McpBackend<Error>) => McpBackend<Error>;
    readonly caller: Effect.Effect<CallerIdentity, Error>;
    readonly owner?: OwnerId | undefined;
    readonly pins?:
      | ((
          app: string,
          forEvent?: { readonly event: string | null },
        ) => Effect.Effect<CallPins | undefined, Error>)
      | undefined;
    readonly admit?: ((app: string) => Effect.Effect<void, Error>) | undefined;
    readonly unversioned?: ((app: string) => Effect.Effect<boolean | undefined>) | undefined;
    readonly listing?: "backend" | "host" | undefined;
    readonly authorizeCall?:
      | ((
          app: string,
          tool: { readonly name: ToolName; readonly readOnly: boolean },
        ) => Effect.Effect<void, Error>)
      | undefined;
    readonly recordCall?:
      | ((
          input: Parameters<McpBackend<Error>["callTool"]>[0],
          work: Effect.Effect<ToolCallResult, Error>,
        ) => Effect.Effect<ToolCallResult, Error>)
      | undefined;
    readonly recordResume?:
      | ((
          requestId: ApprovalRequestId,
          work: Effect.Effect<ToolResumeResult | typeof ToolPending.Type, Error>,
        ) => Effect.Effect<ToolResumeResult | typeof ToolPending.Type, Error>)
      | undefined;
    readonly eventRelayUrl?: ((subscription: string) => string) | undefined;
  },
): McpBackend<E | Error> => {
  const plane = appsHostPlane(executor);
  if (plane === undefined)
    throw new Error(
      "The gateway was given an Executor without the app host: wrap it with withAppsHost first.",
    );
  const ownLooked = new Map<string, ActiveDeployment | undefined>();
  const ownListing: RequestListing = { ids: new Map(), owned: new Map() };
  const lookups = Effect.map(RequestDeployments, (outer) => outer ?? ownLooked);
  const listing = Effect.map(RequestListedIds, (outer) => outer ?? ownListing);
  const servedAsToday = new WeakMap<RequestListing, Set<string>>();
  const todayIn = (listed: RequestListing) => {
    const known = servedAsToday.get(listed);
    if (known !== undefined) return known;
    const made = new Set<string>();
    servedAsToday.set(listed, made);
    return made;
  };
  const isServed = (listed: RequestListing, app: string) =>
    !todayIn(listed).has(app) && listed.ids.get(app) !== undefined;
  const ownedIds = (owner: OwnerId) =>
    Effect.gen(function* () {
      const { owned } = yield* listing;
      const known = owned.get(owner);
      if (known !== undefined) return known;
      const rows = yield* plane.activeIdsOwnedBy(owner);
      owned.set(owner, rows);
      return rows;
    });
  const activeIds = (apps: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const listed = yield* listing;
      const missing = apps.filter((app) => !listed.ids.has(app));
      if (missing.length > 0) {
        const owned = options.owner === undefined ? undefined : listed.owned.get(options.owner);
        const rows =
          owned === undefined
            ? yield* plane.activeIdsFor(missing)
            : owned.filter((row) => missing.includes(row.app));
        for (const app of missing) listed.ids.set(app, undefined);
        for (const row of rows) listed.ids.set(row.app, row.deployment);
      }
      return apps.flatMap((app) => {
        const deployment = listed.ids.get(app);
        return deployment === undefined ? [] : [{ app, deployment }];
      });
    });
  const linkedPins = (app: string) =>
    Effect.gen(function* () {
      const pins = options.pins === undefined ? undefined : yield* options.pins(app);
      if (pins === undefined) return undefined;
      const { user } = yield* options.caller;
      const links = (yield* plane.links(app, user.id)).filter(
        ({ account, shared }) => shared || pins.accounts.includes(account),
      );
      const linked: LinkedPins = {
        by: pins.by,
        accounts: pins.accounts,
        links: links.map(({ name, account }) => `${name}=${account}`),
      };
      return linked;
    });
  const lostQuestions = new Map<string, StoredQuestion | undefined>();
  const backend = withRequestDeployments(given, ownLooked);
  const relayed =
    options.eventRelayUrl === undefined
      ? undefined
      : relayedEvents({
          executor,
          plane,
          backend: backend as McpBackend<Error>,
          caller: options.caller,
          accounts: (app, event) =>
            Effect.gen(function* () {
              const pins =
                options.pins === undefined ? undefined : yield* options.pins(app, { event });
              if (pins === undefined) return undefined;
              const { user } = yield* options.caller;
              const linked = (yield* plane.links(app, user.id)).flatMap(({ account, shared }) =>
                !shared && pins.accounts.includes(account) ? [account] : [],
              );
              return linked.length === 0 ? pins : { by: pins.by, accounts: linked };
            }),
          relayUrl: options.eventRelayUrl,
        });
  const active = (app: string) =>
    Effect.flatMap(lookups, (looked) =>
      looked.has(app)
        ? Effect.succeed(looked.get(app))
        : Effect.tap(plane.active(app), (deployment) =>
            Effect.sync(() => looked.set(app, deployment)),
          ),
    );
  const freshened = (app: string, wait: Duration.Input) =>
    Effect.gen(function* () {
      const known = yield* active(app);
      if (known === undefined) return undefined;
      const relisted = yield* plane.freshen(app, known).pipe(
        Effect.timeout(wait),
        Effect.orElseSucceed(() => false),
      );
      if (!relisted) return known;
      (yield* lookups).delete(app);
      return yield* active(app);
    });
  const searchBatchReads = new WeakMap<ReadonlyArray<AppId>, Effect.Effect<void>>();
  const searchBatchDeployments = (
    listOptions: Parameters<McpBackend<Error>["searchableTools"]>[1],
  ): Effect.Effect<void> =>
    Effect.gen(function* () {
      const batch = listOptions?.searchBatch;
      if (batch === undefined) return;
      const known = searchBatchReads.get(batch);
      if (known !== undefined) return yield* known;
      const looked = yield* lookups;
      const listed = yield* listing;
      const listedUnserved = (app: string) =>
        todayIn(listed).has(app) || (listed.ids.has(app) && listed.ids.get(app) === undefined);
      const missing = batch
        .map((app) => String(app))
        .filter((app) => !looked.has(app) && !listedUnserved(app));
      const read =
        missing.length === 0
          ? Effect.void
          : yield* Effect.cached(
              Effect.suspend(() =>
                Effect.map(plane.activeFor(missing), (rows) => {
                  for (const app of missing) looked.set(app, undefined);
                  for (const row of rows) looked.set(row.app, row);
                }).pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning(
                      "The search batch's deployments could not be read together; each app reads its own",
                      { reason: String(cause) },
                    ),
                  ),
                ),
              ),
            );
      searchBatchReads.set(batch, read);
      return yield* read;
    });
  const tooLarge = (
    deployment: ActiveDeployment,
    over: MemberListTooLarge,
    reading: "search" | "next page" = "search",
  ) => {
    const held =
      over.listed > over.tools
        ? `The first ${over.tools.toLocaleString("en")} of the ${over.listed.toLocaleString("en")} tools in your tool list from this app take`
        : `Your tool list from this app has ${over.tools.toLocaleString("en")} tools in`;
    const effect =
      reading === "search"
        ? `search holds at most ${sizeOf(over.bytesPerList)} in one list, so it shows none of this app's tools for you`
        : `a list can hold at most ${sizeOf(over.bytesPerList)}, so its next page cannot be read`;
    const message = `${held} ${sizeOf(over.bytes)}; ${effect}. They can still be called by name.`;
    return new AppEvaluationFailed({
      app: AppId.make(deployment.app),
      version: VersionId.make(deployment.id),
      reason: message,
      failure: { source: "app", errorName: "ToolListTooLarge", message },
    });
  };
  const listFailed = (deployment: ActiveDeployment, failed: ListingFailed) =>
    new AppEvaluationFailed({
      app: AppId.make(deployment.app),
      version: VersionId.make(deployment.id),
      reason: `Your tool list from this app could not be read: ${failed.message}. Its tools can still be called by name.`,
      failure: {
        source: "app",
        errorName: "ToolListFailed",
        message: failed.message.slice(0, 2_000),
      },
    });
  const askAppReply = (
    deployment: ActiveDeployment,
    identity: CallerIdentity,
    via: string,
    method: string,
    params: Readonly<Record<string, unknown>>,
    within: Duration.Input,
    name?: string,
    kind: AnswerKind = answerKinds[method] ?? "other",
  ): Effect.Effect<{ readonly result: unknown; readonly answersThis: boolean }, AppAskFailed> =>
    Effect.gen(function* () {
      const path = deployment.mcp_path;
      if (path === null)
        return yield* new AppAskFailed({
          method,
          reason: "no-server",
          message: "The app serves no MCP server",
        });
      const running = yield* plane.host.pipe(
        Effect.mapError(
          (cause) => new AppAskFailed({ method, reason: "host-failed", message: String(cause) }),
        ),
      );
      const callerSession = yield* CurrentCallerSession;
      const send = running.fetchFor(deployment.app, identity, {
        via,
        from: "gateway",
        ...(kind === "page"
          ? {}
          : {
              build: deployment.build,
              ...(callerSession === undefined ? {} : { callerSession }),
            }),
      });
      const read: AnswerRead = { text: "", failed: "" };
      const ok = yield* Effect.tryPromise({
        try: (signal) =>
          send(`http://app.internal${path}`, {
            method: "POST",
            signal,
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": method,
              ...(name === undefined ? {} : { "mcp-name": routingHeader(name) }),
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method,
              params: {
                ...params,
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": executorClientCapabilities,
                },
              },
            }),
          }).then((answered) => readAnswer(answered, read)),
        catch: (cause) => {
          read.failed = String(cause);
          return unansweredBecause(cause);
        },
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() =>
            read.bytes === undefined
              ? Effect.void
              : Effect.annotateCurrentSpan({ "executor.app.answer.bytes": read.bytes }),
          ),
        ),
        Effect.withSpan("apps-host.app_answer", {
          attributes: { "executor.app.answer.kind": kind },
        }),
        Effect.mapError((reason) => new AppAskFailed({ method, reason, message: read.failed })),
      );
      const { text } = read;
      const json = text.trimStart().startsWith("{")
        ? text
        : (text
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .find((data) => {
              const id = objectOf(parseJson(data))?.id;
              return id === 1;
            }) ?? "");
      const answer = objectOf(parseJson(json));
      if (answer === undefined)
        return yield* new AppAskFailed({
          method,
          reason: read.notServing === true ? "no-server" : "unreadable",
          message: `The app's answer to ${method} is not a JSON-RPC message`,
        });
      const error = objectOf(answer.error);
      if (error !== undefined && !(kind === "page" && "result" in answer))
        return yield* new AppAskFailed({
          method,
          reason:
            error.code === -32002 ||
            (error.code === -32602 &&
              params.uri !== undefined &&
              objectOf(error.data)?.uri === params.uri)
              ? "no-resource"
              : "app-error",
          ...(typeof error.code === "number" ? { code: error.code } : {}),
          message: typeof error.message === "string" ? error.message : `${method} failed`,
        });
      if (!("result" in answer))
        return yield* new AppAskFailed({
          method,
          reason: "unreadable",
          message: `The app's answer to ${method} has no result`,
        });
      return {
        result: answer.result,
        answersThis: ok && answer.jsonrpc === "2.0" && answer.id === 1 && !("error" in answer),
      };
    }).pipe(
      Effect.timeoutOrElse({
        duration: within,
        orElse: () =>
          Effect.fail(
            new AppAskFailed({
              method,
              reason: "timed-out",
              message: `The app did not answer ${method} within ${Duration.format(Duration.fromInputUnsafe(within))}`,
            }),
          ),
      }),
    );
  const askApp = (...asked: Parameters<typeof askAppReply>) =>
    Effect.map(askAppReply(...asked), ({ result }) => result);
  interface Decided {
    readonly decision: "ask" | "allow" | null;
    readonly revision: string | undefined;
    readonly unread?: true;
  }
  const approvalOf = (
    deployment: ActiveDeployment,
    name: string,
    args: unknown,
    identity: CallerIdentity,
    via: string,
  ): Effect.Effect<Decided> =>
    Effect.gen(function* (): Effect.fn.Return<Decided, unknown> {
      const askedAt = yield* Clock.currentTimeMillis;
      const { result, answersThis } = yield* askAppReply(
        deployment,
        identity,
        via,
        "executor/approval",
        { name, arguments: args },
        APPROVAL_WAIT,
      );
      const answeredAt = yield* Clock.currentTimeMillis;
      if (answeredAt - askedAt > Duration.toMillis(APPROVAL_WAIT))
        return { decision: "ask", revision: undefined, unread: true };
      const approval = objectOf(result)?.approval;
      const revision = objectOf(result)?.revision;
      if (!answersThis || (approval !== "allow" && approval !== "ask" && approval !== null))
        return { decision: "ask", revision: undefined, unread: true };
      return {
        decision: approval,
        revision:
          typeof revision === "string" && revision.length <= MAX_DECIDED_REVISION_LENGTH
            ? revision
            : undefined,
      };
    }).pipe(
      Effect.orElseSucceed((): Decided => ({ decision: "ask", revision: undefined, unread: true })),
    );
  const notServingFailure = (
    deployment: ActiveDeployment,
    state: { readonly reason: string; readonly message: string },
  ) =>
    new AppEvaluationFailed({
      app: AppId.make(deployment.app),
      version: VersionId.make(deployment.id),
      reason: notServing(state),
      failure: {
        source: "app",
        errorName: "NeedsSetup",
        code: state.reason,
        message: notServing(state).slice(0, 2000),
      },
    });
  const toolsFor = (
    deployment: ActiveDeployment,
    names?: ReadonlyArray<string>,
  ): Effect.Effect<
    {
      readonly tools: ReadonlyArray<McpTool>;
      readonly listing: ToolSearchListing;
      readonly digest: string | undefined;
      readonly listedTotal?: number | null;
      readonly unavailable?: MemberList["unavailable"];
      readonly instructions?: string | null;
    },
    Effect.Error<ReturnType<ControlPlane["memberList"]>> | Error
  > =>
    deployment.per_member
      ? Effect.flatMap(options.caller, (caller) => plane.memberList(deployment, caller))
      : Effect.map(plane.tools(deployment, names), (tools) => ({
          tools,
          ...sharedListing(deployment),
        }));
  const sharedListing = (deployment: ActiveDeployment) => ({
    listing: deployment.id as unknown as ToolSearchListing,
    digest: undefined,
    unavailable: deployment.unavailable,
  });
  const appSummary = (app: Pick<App, "id" | "name" | "slug">) => ({
    id: app.id,
    name: app.name,
    slug: app.slug,
  });
  const skillApp = (deployment: ActiveDeployment) =>
    executor.apps
      .get({ app: AppId.make(deployment.app) })
      .pipe(Effect.map((app) => appSummary(app)));
  const catalogSkills = <E>(
    deployment: ActiveDeployment,
    wantedOf: (
      listed: ReadonlyArray<CatalogSkill>,
    ) => Effect.Effect<Exclude<SkillFiles, { readonly choose: ChooseSkillPage }>, E>,
  ): Effect.Effect<{
    readonly skills: ReadonlyArray<CatalogSkill>;
    readonly failure?: string | undefined;
  }> => {
    const path = deployment.mcp_path;
    if (path === null) return Effect.succeed({ skills: [] });
    const reasonOf = (what: string, failure: unknown) =>
      `${what} this app serves from its own MCP server could not be read: ${
        Predicate.hasProperty(failure, "message") ? String(failure.message) : String(failure)
      }`.slice(0, 2_000);
    return Effect.gen(function* () {
      const caller = yield* options.caller;
      const via = yield* viaOf(undefined);
      const startedAt = yield* Clock.currentTimeMillis;
      return yield* plane.mcp(
        deployment.app,
        path,
        caller,
        (client) =>
          Effect.gen(function* () {
            const listed = (yield* client.listSkills()).map((skill) => {
              const root = skill.uri.slice(0, -"SKILL.md".length);
              const uris =
                skill.resources === "dynamic"
                  ? [skill.uri]
                  : [...new Set([skill.uri, ...skill.resources.map(({ uri }) => uri)])];
              const { name, description } = skill.frontmatter;
              const listing: CatalogSkill = {
                name,
                description,
                paths: uris.map((uri) => uri.slice(root.length)),
                digests:
                  skill.resources === "dynamic"
                    ? skill.resources
                    : skill.resources.map(({ uri, digest }) => [uri.slice(root.length), digest]),
                files: {},
              };
              return { skill, root, uris, listing };
            });
            const wanted = yield* wantedOf(listed.map(({ listing }) => listing));
            return yield* Effect.forEach(
              listed,
              ({ skill, root, uris, listing }) =>
                Effect.gen(function* () {
                  const { name } = listing;
                  const files: Record<string, string> = {};
                  const reads = uris.filter(
                    (uri) =>
                      wanted === "all" ||
                      (wanted !== "none" &&
                        wanted.skill === name &&
                        wanted.file === uri.slice(root.length)),
                  );
                  if (reads.length === 0) return listing;
                  const left =
                    startedAt + skillCatalogLimits.filesUntilMs - (yield* Clock.currentTimeMillis);
                  return yield* Effect.forEach(
                    reads,
                    (uri) =>
                      Effect.map(
                        client.readSkillResource({ skill, uri }),
                        ({ contents: [content] }) => {
                          files[uri.slice(root.length)] =
                            content !== undefined && "text" in content ? content.text : "";
                        },
                      ),
                    { discard: true },
                  ).pipe(
                    Effect.timeout(Math.max(0, left)),
                    Effect.as<CatalogSkill>({ ...listing, files }),
                    Effect.catch((error) => {
                      const failure = reasonOf(`The skill ${name}`, error);
                      return Effect.as(
                        Effect.logWarning(
                          "A skill in an app's skill catalog could not be read; its other skills stand",
                          { app: deployment.app, skill: name, reason: failure },
                        ),
                        { ...listing, files: {}, failure } satisfies CatalogSkill,
                      );
                    }),
                  );
                }),
              { concurrency: skillCatalogLimits.skillsAtOnce },
            );
          }),
        undefined,
        undefined,
        { via, from: "gateway", build: deployment.build },
        { skills: true },
      );
    }).pipe(
      Effect.timeout(skillCatalogLimits.ms),
      Effect.map((skills) => ({ skills: inNameOrder(skills) })),
      Effect.catch((error) => {
        const reason = reasonOf("The skills", error);
        return Effect.as(
          Effect.logWarning("An app's skill catalog could not be read; its other skills stand", {
            app: deployment.app,
            reason,
          }),
          { skills: [], failure: reason },
        );
      }),
    );
  };
  const settledAfter = (first: ActiveDeployment) =>
    plane.active(first.app).pipe(
      Effect.flatMap((now) =>
        now?.deploying === true ? Effect.fail(new DeployUnderWay()) : Effect.succeed(now),
      ),
      Effect.retry({ schedule: Schedule.spaced("200 millis"), times: 50 }),
      Effect.orElseSucceed(() => first),
    );
  const catalogOf = (first: ActiveDeployment, wanted: SkillFiles) =>
    Effect.gen(function* () {
      const catalog = yield* catalogFrom(first, wanted);
      if (
        catalog.unread === undefined &&
        catalog.skills.every((skill) => skill.failure === undefined)
      )
        return catalog;
      const now = yield* settledAfter(first);
      return now === undefined || now.id === first.id ? catalog : yield* catalogFrom(now, wanted);
    });
  const catalogFrom = (deployment: ActiveDeployment, wanted: SkillFiles) =>
    Effect.gen(function* () {
      const instructions = deployment.per_member
        ? (yield* toolsFor(deployment).pipe(
            Effect.catch((error) =>
              Effect.fail(
                error instanceof MemberListTooLarge
                  ? tooLarge(deployment, error)
                  : error instanceof ListingFailed
                    ? listFailed(deployment, error)
                    : error,
              ),
            ),
          )).instructions
        : deployment.instructions;
      const readPackaged = yield* Effect.cached(plane.skills(deployment));
      const served = (packaged: ReadonlyArray<StoredSkill>, own: ReadonlyArray<CatalogSkill>) => {
        const fromFiles = usableSkills(packaged);
        const fromServer = usableSkills(own);
        return {
          leftOut: [...fromFiles.leftOut, ...fromServer.leftOut],
          ...servedSkills(
            instructions === undefined || instructions === null ? [] : [toolsSkill(instructions)],
            fromFiles.usable,
            fromServer.usable,
          ),
        };
      };
      const chosen: { asked?: true; page?: SkillPage | undefined } = {};
      const choose = (own: ReadonlyArray<CatalogSkill>, unread?: string) =>
        Effect.gen(function* () {
          const packaged = yield* readPackaged;
          if (packaged === undefined || typeof wanted === "string" || !("choose" in wanted)) return;
          const { skills, leftOut } = served(packaged, inNameOrder(own));
          const reasons = [
            ...(unread === undefined ? [] : [unread]),
            ...leftOut.map(({ reason }) => reason),
          ];
          const revision = yield* sha256(skillsRevision(skills));
          chosen.asked = true;
          chosen.page = wanted.choose({
            version: VersionId.make(deployment.id),
            revision,
            skills: skills.map(({ name, paths, files }) => ({
              name,
              paths: paths ?? Object.keys(files),
            })),
            ...(reasons.length === 0
              ? {}
              : {
                  incomplete: {
                    reason: reasons.join(" ").slice(0, 2_000),
                    retryable: unread !== undefined,
                  },
                }),
          });
        });
      const [packaged, catalog] = yield* Effect.all(
        [
          readPackaged,
          catalogSkills(deployment, (listed) =>
            typeof wanted === "string" || !("choose" in wanted)
              ? Effect.succeed(wanted)
              : Effect.map(choose(listed), () =>
                  chosen.page === undefined
                    ? ("none" as const)
                    : { skill: chosen.page.name, file: chosen.page.file },
                ),
          ),
        ],
        { concurrency: 2 },
      );
      const lost = chosen.page === undefined ? undefined : catalog.failure;
      if (chosen.asked === undefined) yield* choose(catalog.skills, catalog.failure);
      const app = yield* skillApp(deployment);
      if (packaged === undefined) return yield* new StorageError();
      const { skills, replaced, shadowed, leftOut } = served(packaged, catalog.skills);
      for (const name of replaced) {
        const key = `${deployment.id}\u0000${name}`;
        if (replacementsLogged.has(key)) continue;
        replacementsLogged.add(key);
        yield* Effect.logWarning(
          "A packaged skill is replaced by the app's skill catalog: the catalog's skill of that name is served",
          { app: deployment.app, version: deployment.id, skill: name },
        );
      }
      for (const name of shadowed) {
        const key = `${deployment.id}\u0000tools\u0000${name}`;
        if (replacementsLogged.has(key)) continue;
        replacementsLogged.add(key);
        yield* Effect.logWarning(
          "A skill in the app's skill catalog is not served: its name is the app's generated tools skill",
          { app: deployment.app, version: deployment.id, skill: name },
        );
      }
      const reasons = [
        ...(catalog.failure === undefined ? [] : [catalog.failure]),
        ...leftOut.map(({ reason }) => reason),
      ];
      return {
        app,
        version: VersionId.make(deployment.id),
        revision: yield* sha256(skillsRevision(skills)),
        skills,
        unread: catalog.failure,
        leftOut,
        page: chosen.page,
        lost,
        ...(reasons.length === 0
          ? {}
          : {
              unavailable: {
                reason: reasons.join(" ").slice(0, 2_000),
                retryable: catalog.failure !== undefined,
              },
            }),
      };
    });
  type Catalog = Effect.Success<ReturnType<typeof catalogFrom>>;
  const skillUnread = ({ app, version }: Catalog, reason: string) =>
    new AppEvaluationFailed({
      app: app.id,
      version,
      reason,
      failure: { source: "app", errorName: "SkillCatalogFailed", message: reason },
    });
  const documentOf = (
    { app, version, revision }: Catalog,
    skill: ServedSkill | undefined,
    file: string,
  ) => {
    const content = skill?.files[file];
    return skill === undefined || content === undefined
      ? undefined
      : ({
          name: skill.name,
          description: skill.description,
          revision,
          app,
          version,
          file,
          content,
          files: skill.paths ?? Object.keys(skill.files),
        } as AppSkillDocument);
  };
  const pendingApproval = (
    deployment: ActiveDeployment,
    tool: McpTool,
    input: unknown,
    identity: CallerIdentity,
    issuer: string | undefined,
    pins: LinkedPins | undefined,
    revision: string | undefined,
    answered:
      | (Answered & { readonly coverage: NonNullable<QuestionResend["approved"]> })
      | undefined,
  ) =>
    Effect.gen(function* () {
      const requestId = ApprovalRequestId.make(`apr_${crypto.randomUUID()}`);
      const expiresAt = (yield* Clock.currentTimeMillis) + defaultToolApprovalLimits.ttlMs;
      const call = yield* CurrentMcpCall;
      call?.askedWith(requestId, pinsKey(pins));
      yield* plane.approvals.record({
        id: requestId,
        app: deployment.app,
        deployment: deployment.id,
        tool: tool.name,
        input,
        caller: {
          ...identity,
          ...(pins === undefined ? {} : { pins }),
          ...(answered === undefined
            ? {}
            : {
                answered: {
                  saved: answered.saved,
                  round: answered.round,
                  readOnly: answered.readOnly,
                  definition: answered.coverage.revision,
                  links: answered.coverage.links,
                },
              }),
        },
        issuer,
        origin: call?.origin,
        ...(revision === undefined ? {} : { revision }),
        expiresAt: new Date(expiresAt),
      });
      const pending: ToolCallResult = {
        status: "approval-required",
        requestId,
        invocation: approvalInvocation(deployment, tool, input),
        elicitation: {
          mode: "form",
          message: `Approve ${tool.name}?${answered === undefined ? "" : `\n\n${approvalAfterAnswer}`}\n\nArguments:\n${JSON.stringify(input, null, 2)}`,
          requestedSchema: { type: "object", properties: {} },
        },
        expiresAt,
      };
      return pending;
    });
  type Asking = {
    readonly deployment: ActiveDeployment;
    readonly tool: McpTool;
    readonly readOnly: boolean;
    readonly input: unknown;
    readonly identity: CallerIdentity;
    readonly callOptions: ToolInvocationOptions | undefined;
    readonly failed: (reason: string) => ToolCallFailed;
    readonly pins: LinkedPins | undefined;
    readonly approved: QuestionResend["approved"];
  };
  const keptPins = (failed: Asking["failed"], asked: unknown, now: LinkedPins | undefined) =>
    pinsKey(asked) === pinsKey(now)
      ? Effect.void
      : failed(
          "The accounts this connection may use the app with changed while the question waited, so the call was not sent again.",
        );
  const askAll = (
    asking: Asking,
    requestState: string | null,
    start: Readonly<Record<string, unknown>>,
    questions: ReadonlyArray<{ readonly key: string; readonly form: Form }>,
  ) =>
    Effect.gen(function* () {
      const answers: Record<string, unknown> = { ...start };
      for (const [index, { key, form }] of questions.entries()) {
        const ask = asking.callOptions?.elicitation;
        if (ask === undefined)
          return yield* asking.failed(
            "The tool asked a question, and this caller cannot be asked one.",
          );
        const signal = new AbortController().signal;
        const call = yield* CurrentMcpCall;
        if (call === undefined) {
          answers[key] = yield* ask(form, signal).pipe(
            Effect.mapError((error) =>
              asking.failed(`The question could not be answered: ${error.reason}`),
            ),
          );
          continue;
        }
        const id = ElicitationRequestId.make(`elc_${crypto.randomUUID()}`);
        call.askedWith(id, pinsKey(asking.pins));
        const resend: QuestionResend | null =
          call.origin === "call"
            ? {
                deployment: asking.deployment.id,
                tool: asking.tool.name,
                readOnly: asking.readOnly,
                path: call.path,
                input: asking.input as Json,
                requestState,
                answers: answers as Record<string, Json>,
                key,
                form: form as unknown as Json,
                remaining: questions
                  .slice(index + 1)
                  .map((next) => ({ key: next.key, form: next.form as unknown as Json })),
                ...(asking.pins === undefined ? {} : { pins: asking.pins }),
                ...(asking.approved === undefined ? {} : { approved: asking.approved }),
              }
            : null;
        yield* plane.questions.record({
          id,
          app: asking.deployment.app,
          origin: call.origin,
          caller: call.caller,
          callerUser: asking.identity.user.id,
          callerOrganization: asking.identity.organization.id,
          resend,
          expiresAt: new Date((yield* Clock.currentTimeMillis) + QUESTION_TTL_MS),
        });
        answers[key] = yield* call.ask(id, form, signal).pipe(
          Effect.mapError((error) =>
            asking.failed(`The question could not be answered: ${error.reason}`),
          ),
          Effect.onExit((exit) =>
            Exit.isSuccess(exit) || (Exit.hasInterrupts(exit) && call.stopping())
              ? Effect.void
              : plane.questions.claim(id).pipe(Effect.ignore),
          ),
        );
        const removed = yield* plane.questions
          .claim(id)
          .pipe(
            Effect.mapError(() =>
              asking.failed(
                "Executor could not mark the question as answered, so the rest of the call did not run.",
              ),
            ),
          );
        if (removed === undefined)
          return yield* asking.failed("This question was already answered.");
      }
      if (questions.length > 0 && asking.pins !== undefined)
        yield* keptPins(asking.failed, asking.pins, yield* linkedPins(asking.deployment.app));
      return answers;
    });
  const roundOf = (
    { deployment, pins }: Asking,
    requestState: string | null,
    answers: Readonly<Record<string, unknown>>,
  ): AnsweredRound => ({
    deployment: deployment.id,
    requestState,
    answers: answers as Record<string, Json>,
    ...(pins === undefined ? {} : { pins }),
  });
  const waitingQuestion = (
    stored: StoredQuestion | undefined,
    deployment: ActiveDeployment,
    input: Parameters<McpBackend<Error>["callTool"]>[0],
    identity: CallerIdentity,
    failed: Asking["failed"],
    pins: LinkedPins | undefined,
  ) =>
    Effect.gen(function* () {
      const resend = stored?.resend ?? null;
      if (stored === undefined || resend === null)
        return yield* failed("This question was already answered.");
      if (stored.expired) return yield* failed("This question expired before it was answered.");
      if (
        stored.app !== input.app ||
        resend.tool !== input.tool ||
        stored.caller_user !== identity.user.id ||
        stored.caller_organization !== identity.organization.id
      )
        return yield* failed("This question belongs to another call.");
      if (resend.deployment !== deployment.id) return yield* failed(DEPLOYED_AGAIN);
      yield* keptPins(failed, resend.pins, pins);
      return resend;
    });
  const resumedRound = (
    { saved, round }: Answered,
    input: Parameters<McpBackend<Error>["callTool"]>[0],
    asking: Asking,
  ) =>
    Effect.gen(function* () {
      if (saved === undefined) {
        if (round === undefined) return undefined;
        if (round.deployment !== asking.deployment.id) return yield* asking.failed(DEPLOYED_AGAIN);
        yield* keptPins(asking.failed, round.pins, asking.pins);
        return { round, askedMore: false };
      }
      const resend = yield* waitingQuestion(
        yield* plane.questions.claim(saved.id),
        asking.deployment,
        input,
        asking.identity,
        asking.failed,
        asking.pins,
      );
      const answers = yield* askAll(
        { ...asking, input: resend.input },
        resend.requestState,
        { ...resend.answers, [resend.key]: saved.response },
        resend.remaining.map((next) => ({ key: next.key, form: next.form as unknown as Form })),
      );
      return {
        round: roundOf(asking, resend.requestState, answers),
        askedMore: resend.remaining.length > 0,
      };
    });
  const viaFrom = (origin: McpCallOrigin | null | undefined, issuer?: string | null) =>
    origin === undefined || origin === null
      ? (issuer ?? "agent")
      : origin === "execute"
        ? "execute"
        : "call";
  const viaOf = (issuer: string | undefined) =>
    Effect.map(CurrentMcpCall, (call) => viaFrom(call?.origin, issuer));
  const note = (
    deployment: Pick<ActiveDeployment, "app" | "build">,
    tool: string,
    identity: CallerIdentity,
    outcome: "awaiting_approval" | "denied",
    approval: string,
    via: string,
    ended?: { readonly tag: string; readonly message: string },
  ) =>
    Effect.gen(function* () {
      const running = yield* plane.host;
      const now = yield* Clock.currentTimeMillis;
      const lost = (error: string) =>
        running.records(deployment.app, { op: "lost", error }).pipe(
          Effect.flatMap((answer) => (answer.ok ? Effect.void : Effect.fail(answer.error.message))),
          Effect.catchCause((cause) =>
            Effect.logError(
              `The ${outcome} row for ${tool} (${approval}) was not recorded, nor counted: ${error}`,
              cause,
            ),
          ),
        );
      const answer = yield* running
        .records(deployment.app, {
          op: "note",
          row: {
            id: crypto.randomUUID(),
            kind: "tool",
            name: tool,
            via,
            callerUser: identity.user.id,
            callerOrg: identity.organization.id,
            reference: (yield* failureReference) ?? null,
            traceId: null,
            version: deployment.build,
            startedAt: now,
            durationMs: 0,
            outcome,
            statusCode: null,
            errorTag: ended?.tag ?? null,
            errorMessage: ended?.message ?? null,
            bytesOut: null,
            approval,
          },
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.as(lost(`The app host did not take the row: ${Cause.pretty(cause)}`), null),
          ),
        );
      if (answer !== null && !answer.ok) yield* lost(answer.error.message);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError(`The ${outcome} row for ${tool} (${approval}) was not recorded`, cause),
      ),
    );
  const undelivered = (app: string, lost: AnswerLost) =>
    plane.host.pipe(
      Effect.flatMap((running) =>
        running.records(app, {
          op: "undelivered",
          invocation: lost.invocation,
          status: lost.status,
        }),
      ),
      Effect.map((answer) => answer.ok && answer.value === true),
      Effect.tapError((error) =>
        Effect.logWarning("A lost answer's record could not be marked undelivered", {
          app,
          invocation: lost.invocation,
          error: String(error),
        }),
      ),
      Effect.orElseSucceed(() => false),
    );
  const attempt = (
    round: number,
    input: Parameters<McpBackend<Error>["callTool"]>[0],
    callOptions: ToolInvocationOptions | undefined,
    approved: boolean,
    approval?: string,
    origin?: McpCallOrigin | null,
    issuer?: string | null,
    approvedRevision?: string | null,
    progress: Progress = { tool: { readOnly: false }, ranBefore: false },
  ) =>
    Effect.gen(function* () {
      const resuming = yield* ResumingQuestion;
      progress.ranBefore = resuming !== undefined;
      progress.tool = { readOnly: resuming?.readOnly === true };
      const startedBy = issuer ?? callOptions?.issuer;
      const via =
        origin === undefined ? yield* viaOf(startedBy) : viaFrom(origin, startedBy ?? null);
      const known = yield* active(input.app);
      if (known === undefined) return yield* new StorageError();
      if (known.needs_setup !== null)
        yield* plane.freshen(input.app, known).pipe(Effect.timeout("10 seconds"), Effect.ignore);
      const deployment =
        (known.needs_setup === null ? known : yield* plane.active(input.app)) ?? known;
      const version = VersionId.make(deployment.id);
      if (deployment.needs_setup !== null)
        return yield* newFormatFailure(
          new ToolCallFailed({
            app: input.app,
            version,
            tool: input.tool,
            ...notReached(
              progress,
              notServing(deployment.needs_setup),
              deployment.needs_setup.reason === "deploying",
            ),
          }),
        );
      if (deployment.mcp_path === null)
        return yield* new ToolNotFound({ app: input.app, version, tool: input.tool });
      const memberListed = deployment.per_member
        ? yield* plane.memberTool(deployment, yield* options.caller, input.tool)
        : undefined;
      const memberTool: McpTool | undefined = deployment.per_member
        ? (memberListed ?? {
            name: input.tool,
            description: "",
            inputSchema: { type: "object" },
            readOnly: false,
            approval: "per-call",
          })
        : undefined;
      const listed = (candidate: ActiveDeployment) => plane.tool(candidate, input.tool);
      const found = memberTool === undefined ? yield* listed(deployment) : undefined;
      const relisted =
        memberTool === undefined && found === undefined
          ? yield* plane.relist(input.app).pipe(
              Effect.timeout("10 seconds"),
              Effect.catch((failure) =>
                Effect.fail(
                  newFormatFailure(
                    new ToolCallFailed({
                      app: input.app,
                      version,
                      tool: input.tool,
                      ...notReached(
                        progress,
                        `The app's tool listing could not be read, so Executor cannot tell whether it has this tool: ${"message" in failure ? failure.message : String(failure)}`,
                        true,
                      ),
                    }),
                  ),
                ),
              ),
            )
          : undefined;
      if (relisted !== undefined) (yield* lookups).delete(input.app);
      const tool =
        memberTool ?? found ?? (relisted === undefined ? undefined : yield* listed(relisted));
      if (tool === undefined)
        return yield* new ToolNotFound({ app: input.app, version, tool: input.tool });
      const sent = { readOnly: tool.readOnly && resuming?.readOnly !== false };
      const mcpCall = yield* CurrentMcpCall;
      if (
        !visibleToModel(tool.ui) &&
        !approved &&
        resuming === undefined &&
        mcpCall?.audience !== "app"
      )
        return yield* new ToolNotFound({ app: input.app, version, tool: input.tool });
      yield* plane.freshenLater(input.app, deployment);
      if (options.authorizeCall !== undefined)
        yield* options.authorizeCall(input.app, {
          name: ToolName.make(tool.name),
          readOnly: tool.readOnly,
        });
      if (!deployment.per_member || memberListed !== undefined)
        (yield* ToolCallKindObserved)?.known(tool.readOnly ? "query" : "mutation");
      const identity = yield* options.caller;
      const pins = yield* linkedPins(input.app);
      const acceptedAutomatically = yield* AcceptedAutomatically;
      const automatic = mcpCall?.approval === "client" || acceptedAutomatically;
      const asked =
        !approved && tool.approval === "per-call"
          ? yield* approvalOf(deployment, tool.name, input.input ?? {}, identity, via)
          : undefined;
      const decided = asked?.decision ?? null;
      const revision = approved
        ? (approvedRevision ?? undefined)
        : (asked?.revision ?? tool.revision);
      const covers = Effect.gen(function* () {
        const links = yield* plane.links(input.app, identity.user.id);
        return {
          revision:
            revision ??
            `listed:${yield* sha256Hex(
              JSON.stringify([tool.description, tool.inputSchema, tool.readOnly, tool.approval]),
            )}`,
          links: links.map(({ name, account }) => `${name}=${account}`).sort(),
        };
      });
      const approvedByPerson = approved && !acceptedAutomatically;
      const coverage =
        resuming !== undefined
          ? yield* covers
          : approvedByPerson && callOptions?.elicitation !== undefined
            ? yield* covers.pipe(Effect.orElseSucceed(() => undefined))
            : undefined;
      const earlier = resuming?.approved;
      const kept =
        earlier !== undefined &&
        (asked?.unread !== true || resuming?.approvedNow === true) &&
        JSON.stringify([earlier.revision, earlier.links]) ===
          JSON.stringify([coverage?.revision, coverage?.links])
          ? earlier
          : undefined;
      const settled = approved || kept !== undefined;
      const failed = (reason: string) =>
        newFormatFailure(
          new ToolCallFailed({
            app: input.app,
            version,
            tool: input.tool,
            reason,
            ...mayHaveChanged(progress.tool),
          }),
        );
      const ask =
        decided === "ask"
          ? true
          : (decided === "allow" && mcpCall?.approval !== "executor") ||
              (resuming !== undefined && automatic)
            ? false
            : askFirst(tool);
      if (!settled && ask) {
        if (resuming?.saved !== undefined)
          yield* waitingQuestion(
            yield* plane.questions.read(resuming.saved.id),
            deployment,
            input,
            identity,
            failed,
            pins,
          );
        const pending = yield* pendingApproval(
          deployment,
          tool,
          input.input ?? {},
          identity,
          callOptions?.issuer,
          pins,
          revision,
          resuming === undefined || coverage === undefined ? undefined : { ...resuming, coverage },
        );
        if (pending.status === "approval-required" && decided === "ask")
          mcpCall?.insist(pending.requestId);
        if (
          pending.status === "approval-required" &&
          (mcpCall?.approval !== "client" || decided === "ask")
        )
          yield* note(deployment, tool.name, identity, "awaiting_approval", pending.requestId, via);
        return pending;
      }
      const asking: Asking = {
        deployment,
        tool,
        readOnly: progress.tool.readOnly,
        input: input.input ?? {},
        identity,
        callOptions,
        failed,
        pins,
        approved: kept,
      };
      const resumed =
        resuming === undefined ? undefined : yield* resumedRound(resuming, input, asking);
      const answered = resumed?.round;
      if (answered !== undefined && resumed?.askedMore === true)
        return {
          status: "answered" as const,
          round: answered,
          approved: kept,
          readOnly: progress.tool.readOnly,
          resent: resuming?.resent,
        };
      const extra: Record<string, unknown> | undefined =
        answered !== undefined
          ? {
              ...canAsk,
              inputResponses: answered.answers,
              ...(answered.requestState === null ? {} : { requestState: answered.requestState }),
            }
          : callOptions?.elicitation === undefined
            ? undefined
            : canAsk;
      let result: McpCallResult;
      let sentVia = resuming?.resent?.via ?? via;
      const since = Date.now();
      let callKey = crypto.randomUUID();
      let sentAgainNotStarted = resuming?.resent?.notStarted ?? false;
      while (true) {
        let asked: InputRequired | undefined;
        const reply = yield* plane
          .callTool(
            input.app,
            deployment.mcp_path,
            identity,
            {
              name: tool.name,
              inputSchema: tool.inputSchema,
              ...(tool.description === "" ? {} : { description: tool.description }),
              arguments: input.input ?? {},
            },
            (message) => {
              asked = inputRequiredOf(message) ?? asked;
            },
            extra,
            {
              via: sentVia,
              invocation: callKey,
              reference: (yield* failureReference) ?? null,
              ...(approval === undefined ? {} : { approval }),
              build: deployment.build,
              ...(revision === undefined ? {} : { revision }),
              ...(pins === undefined ? {} : { pins: { by: pins.by, accounts: pins.accounts } }),
              ...(callOptions?.callerSession === undefined
                ? {}
                : { callerSession: callOptions.callerSession }),
            },
          )
          .pipe(Effect.result);
        if (asked === undefined) {
          if (reply._tag === "Failure") {
            if (Schema.is(StorageError)(reply.failure))
              return yield* newFormatFailure(
                new ToolCallFailed({
                  app: input.app,
                  version,
                  tool: input.tool,
                  ...notReached(
                    progress,
                    "The app host is not running, so the call did not run.",
                    true,
                  ),
                }),
              );
            const stop = platformStopIn(reply.failure);
            if (stop?.tag !== "NotStarted" && stop?.tag !== "OrganizationNotNamed")
              progress.tool = sent;
            const lost = answerLostIn(reply.failure);
            if (lost !== undefined) {
              const ran = yield* undelivered(input.app, lost);
              if (progress.tool.readOnly && sentVia === via) {
                progress.ranBefore = true;
                sentVia = `resent:${via}`;
                callKey = crypto.randomUUID();
                continue;
              }
              const restarted = platformStops.answerLost(lost.status, ran);
              return yield* newFormatFailure(
                new ToolCallFailed({
                  app: input.app,
                  version,
                  tool: input.tool,
                  reason: restarted.message,
                  stopped: { ...restarted, tag: "AppHostRestarted" },
                  ...mayHaveChanged(progress.tool),
                }),
              );
            }
            if (stop?.tag === "NotStarted" && stop.retryable && !sentAgainNotStarted) {
              sentAgainNotStarted = true;
              sentVia = sentVia.startsWith("resent:") ? sentVia : `resent:${via}`;
              continue;
            }
            const ended =
              stop === undefined ? undefined : stoppedCall(stop, progress, sentVia === via);
            if (ended === "resend") {
              progress.ranBefore = true;
              sentVia = `resent:${via}`;
              callKey = crypto.randomUUID();
              continue;
            }
            if (ended !== undefined)
              return yield* newFormatFailure(
                new ToolCallFailed({ app: input.app, version, tool: input.tool, ...ended }),
              );
            const hostFailure = hostFailureIn(reply.failure);
            return yield* failed(
              hostFailure ?? `The app's MCP server failed the call: ${String(reply.failure)}`,
            );
          }
          progress.tool = sent;
          result = reply.success;
          break;
        }
        const questions = asked;
        progress.ranBefore = true;
        progress.tool = sent;
        (yield* ToolAsked)(sent.readOnly);
        if (round === MAX_QUESTION_ROUNDS) return yield* failed("The tool kept asking questions.");
        if (callOptions?.elicitation === undefined)
          return yield* failed("The tool asked a question, and this caller cannot be asked one.");
        const pendingQuestions: Array<{ readonly key: string; readonly form: Form }> = [];
        for (const [key, request] of Object.entries(questions.inputRequests)) {
          if (request.method !== "elicitation/create")
            return yield* failed(unanswerableRequest(request.method));
          const form = formOf(request.params);
          if (form === undefined)
            return yield* failed(
              objectOf(request.params)?.mode === "url"
                ? "The tool asked the person to open a link (URL-mode elicitation), which Executor cannot show yet: it shows only form questions. Change the tool to ask with a form, or to return the link in its result."
                : "The tool asked a question Executor cannot show: a form question needs a message and a requestedSchema object.",
            );
          pendingQuestions.push({ key, form });
        }
        const requestState = questions.requestState ?? null;
        const covered = approvedByPerson ? coverage : asking.approved;
        const answers = yield* askAll(
          { ...asking, readOnly: progress.tool.readOnly, approved: covered },
          requestState,
          {},
          pendingQuestions,
        );
        return {
          status: "answered" as const,
          round: roundOf(asking, requestState, answers),
          approved: covered,
          readOnly: progress.tool.readOnly,
          resent: { via: sentVia, notStarted: sentAgainNotStarted },
        };
      }
      if (result.isError === true) {
        const error = toolErrorOf(result, progress.tool.readOnly, callKey);
        const hint = yield* plane.commandHint(input.app, since, error.reason);
        return yield* newFormatFailure(
          new ToolCallFailed({
            app: input.app,
            version,
            tool: input.tool,
            ...hintedError(error, hint),
          }),
        );
      }
      const value = Schema.decodeUnknownOption(JsonValue)(callValue(result));
      const completed: ToolCallResult = {
        status: "completed",
        value: value._tag === "Some" ? value.value : null,
      };
      return completed;
    }).pipe(Effect.mapError(failedAfter(progress)));
  const run = (
    input: Parameters<typeof attempt>[1],
    callOptions: Parameters<typeof attempt>[2],
    approved: boolean,
    approval?: string,
    origin?: McpCallOrigin | null,
    issuer?: string | null,
    approvedRevision?: string | null,
  ) =>
    Effect.gen(function* () {
      let answered = yield* ResumingQuestion;
      let settled = approved;
      for (let round = 0; ; round++) {
        const sent = yield* attempt(
          round,
          input,
          callOptions,
          settled,
          approval,
          origin,
          issuer,
          approvedRevision,
        ).pipe(Effect.provideService(ResumingQuestion, answered));
        if (sent.status !== "answered") return sent;
        answered = {
          round: sent.round,
          approved: sent.approved,
          readOnly: sent.readOnly,
          ...(sent.resent === undefined ? {} : { resent: sent.resent }),
        };
        settled = false;
      }
    });
  const hosted: McpBackend<Error> = {
    ...(backend as unknown as McpBackend<Error>),
    listApps: (input) =>
      Effect.gen(function* () {
        const wanted = yield* activeIds(input?.ids ?? []);
        if (wanted.length === 0) return [];
        const apps = yield* appListOf(executor)({
          ids: wanted.map((deployment) => AppId.make(deployment.app)),
        });
        const versions = new Map(wanted.map((active) => [active.app, active.deployment]));
        return apps.flatMap((app) => {
          const version = versions.get(app.id);
          return version === undefined
            ? []
            : [{ ...appSummary(app), activeVersion: VersionId.make(version) }];
        });
      }).pipe(withOwnLookups(ownLooked)),
    hostPicksAccounts: () => Effect.succeed(true),
    listAccounts: () => Effect.succeed({}),
    listTools: (input, listOptions) =>
      Effect.gen(function* () {
        const found = yield* active(input.app);
        if (found === undefined) return yield* new StorageError();
        const stored = found.listed_at !== null && found.needs_setup === null;
        const deployment = stored ? found : ((yield* freshened(input.app, "5 seconds")) ?? found);
        if (stored) yield* plane.freshenLater(input.app, deployment);
        if (deployment.deploying) return yield* notServingFailure(deployment, deployingState);
        if (deployment.needs_setup !== null)
          return yield* notServingFailure(deployment, deployment.needs_setup);
        const names = stored && !deployment.per_member ? listOptions?.names : undefined;
        const { tools } = yield* toolsFor(deployment, names).pipe(
          Effect.catch((error) =>
            error instanceof MemberListTooLarge
              ? input.cursor === undefined
                ? Effect.succeed({ tools: [] as ReadonlyArray<McpTool> })
                : Effect.fail(tooLarge(deployment, error, "next page"))
              : deployment.per_member && error instanceof ListingFailed
                ? input.cursor === undefined
                  ? Effect.succeed({ tools: [] as ReadonlyArray<McpTool> })
                  : Effect.fail(listFailed(deployment, error))
                : Effect.fail(error),
          ),
        );
        const page = pageOfTools(tools, input);
        return {
          version: VersionId.make(deployment.id),
          accounts: noAccounts,
          items: page.tools.map((tool) => toolOf(deployment, tool)),
          routers: [],
          ...(page.next === undefined ? {} : { next: page.next }),
          ...(names === undefined ? {} : { namedOnly: true as const }),
        };
      }),
    searchableTools: (input) =>
      Effect.gen(function* () {
        const found = yield* active(input.app);
        if (found === undefined) return yield* new StorageError();
        const deployment =
          found.needs_setup === null
            ? found
            : ((yield* freshened(input.app, "5 seconds")) ?? found);
        if (deployment.deploying) return yield* notServingFailure(deployment, deployingState);
        if (deployment.needs_setup !== null)
          return yield* notServingFailure(deployment, deployment.needs_setup);
        yield* plane.freshenInTurn(input.app, deployment);
        const member = deployment.per_member
          ? yield* Effect.flatMap(options.caller, (caller) =>
              plane.memberList(deployment, caller, "in turn"),
            ).pipe(
              Effect.catch((error) =>
                Effect.fail(
                  error instanceof MemberListTooLarge
                    ? tooLarge(deployment, error)
                    : error instanceof ListingFailed
                      ? listFailed(deployment, error)
                      : error,
                ),
              ),
            )
          : undefined;
        const listed = member ?? sharedListing(deployment);
        return {
          listing: listed.listing,
          target: listed.digest,
          version: VersionId.make(deployment.id),
          accounts: noAccounts,
          routers: [],
          ...(member?.listedTotal === undefined || member.listedTotal === null
            ? {}
            : { partialList: { listed: member.listedTotal, held: member.tools.length } }),
          ...(listed.unavailable === undefined || listed.unavailable === null
            ? {}
            : { unavailableParts: listed.unavailable }),
        };
      }),
    describeTool: (input) =>
      Effect.gen(function* () {
        const deployment = yield* active(input.app);
        if (deployment === undefined || deployment.id !== input.version) return undefined;
        const answered = yield* askApp(
          deployment,
          yield* options.caller,
          yield* viaOf(undefined),
          "executor/describe",
          { name: input.tool },
          "10 seconds",
        );
        const tool = objectOf(objectOf(answered)?.tool);
        if (tool === undefined) return undefined;
        if (typeof tool.name !== "string" || objectOf(tool.inputSchema) === undefined)
          return yield* new AppAskFailed({
            method: "executor/describe",
            reason: "unreadable",
            message: "The app's answer to executor/describe is not a tool",
          });
        return toolOf(deployment, storedToolOf(tool as unknown as ListedTool));
      }).pipe(
        Effect.tapError((failure) =>
          Effect.logWarning("An app could not describe a summarised tool", {
            app: input.app,
            tool: input.tool,
            error: String(failure),
          }),
        ),
      ),
    callTool: (input, callOptions) => run(input, callOptions, false),
    resumeLostQuestion: (caller, requestId) =>
      Effect.gen(function* () {
        const stored = yield* plane.questions.read(requestId);
        lostQuestions.set(requestId, stored);
        if (stored === undefined || stored.caller !== caller) return undefined;
        const identity = yield* options.caller;
        if (
          stored.caller_user !== identity.user.id ||
          stored.caller_organization !== identity.organization.id
        )
          return undefined;
        if (stored.expired) {
          yield* plane.questions.claim(requestId);
          return { status: "expired" } satisfies LostQuestion;
        }
        const resend = stored.resend;
        if (stored.origin !== "call" || resend === null) {
          yield* plane.questions.claim(requestId);
          return { status: "program-lost", origin: stored.origin } satisfies LostQuestion;
        }
        const call = {
          app: AppId.make(stored.app),
          tool: ToolName.make(resend.tool),
          input: resend.input as Parameters<McpBackend<Error>["callTool"]>[0]["input"],
        };
        return {
          status: "call",
          path: resend.path,
          call,
          readOnly: resend.readOnly === true,
          form: resend.form as unknown as Form,
          answer: (response, answerOptions) =>
            run(call, answerOptions, false, undefined, stored.origin).pipe(
              Effect.provideService(ResumingQuestion, {
                saved: { id: requestId, response },
                approved: resend.approved,
                readOnly: resend.readOnly === true,
              }),
            ),
        } satisfies LostQuestion;
      }),
    resumeInvocation: (request, response, resumeOptions) =>
      Effect.gen(function* () {
        const stored = yield* plane.approvals.claim(request.requestId);
        if (stored === undefined)
          return { status: "already-consumed" as const, requestId: request.requestId };
        const answered = answeredIn(stored.caller);
        const unsent = (reason: string) => (answered === undefined ? reason : restOfCall(reason));
        return yield* Effect.gen(function* () {
          if (stored.expired) {
            const deployment = yield* active(stored.app).pipe(
              Effect.orElseSucceed(() => undefined),
            );
            if (deployment !== undefined)
              yield* note(
                deployment,
                stored.tool,
                yield* options.caller,
                "denied",
                request.requestId,
                viaFrom(stored.origin, stored.issuer),
                {
                  tag: "ApprovalExpired",
                  message: unsent(
                    "The approval was not answered before it expired, so the call did not run.",
                  ),
                },
              );
            return {
              status: "failed" as const,
              requestId: request.requestId,
              reason: "expired" as const,
            };
          }
          const caller = yield* options.caller;
          const saved = objectOf(stored.caller);
          if (
            caller.user.id !== objectOf(saved?.["user"])?.["id"] ||
            caller.organization.id !== objectOf(saved?.["organization"])?.["id"] ||
            pinsKey(saved?.["pins"]) !== pinsKey(yield* linkedPins(stored.app))
          )
            return {
              status: "failed" as const,
              requestId: request.requestId,
              reason: "context-changed" as const,
            };
          if (response.action !== "accept" && answered?.saved !== undefined)
            yield* plane.questions.claim(answered.saved.id);
          if (response.action === "decline") {
            const deployment = yield* active(stored.app);
            if (deployment !== undefined)
              yield* note(
                deployment,
                stored.tool,
                caller,
                "denied",
                request.requestId,
                viaFrom(stored.origin, stored.issuer),
              );
            return { status: "denied" as const, requestId: request.requestId };
          }
          if (response.action !== "accept")
            return { status: "cancelled" as const, requestId: request.requestId };
          const current = yield* active(stored.app);
          if (current === undefined || current.id !== stored.deployment) {
            if (current !== undefined)
              yield* note(
                current,
                stored.tool,
                caller,
                "denied",
                request.requestId,
                viaFrom(stored.origin, stored.issuer),
                {
                  tag: "VersionChanged",
                  message: unsent(
                    "The app changed version after this call was saved for approval, so the call did not run.",
                  ),
                },
              );
            return {
              status: "failed" as const,
              requestId: request.requestId,
              reason: "context-changed" as const,
            };
          }
          const ran = yield* run(
            {
              app: AppId.make(stored.app),
              tool: ToolName.make(stored.tool),
              input: stored.input as Parameters<McpBackend<Error>["callTool"]>[0]["input"],
            },
            resumeOptions,
            answered === undefined,
            request.requestId,
            stored.origin,
            stored.issuer,
            stored.revision,
          ).pipe(
            Effect.provideService(
              ResumingQuestion,
              answered === undefined
                ? undefined
                : {
                    ...answered,
                    readOnly: answered.readOnly === true,
                    approved: { revision: answered.definition, links: answered.links },
                    approvedNow: true as const,
                  },
            ),
            Effect.result,
          );
          if (ran._tag === "Failure") {
            if (Schema.is(ToolCallFailed)(ran.failure))
              return {
                status: "failed" as const,
                requestId: request.requestId,
                reason: "execution-failed" as const,
                error: ran.failure,
              };
            return yield* Effect.fail(ran.failure);
          }
          return ran.success;
        });
      }),
    listSkills: (input) =>
      Effect.gen(function* () {
        const deployment = yield* active(input.app);
        if (deployment === undefined) return yield* new StorageError();
        if (deployment.deploying) return yield* notServingFailure(deployment, deployingState);
        const {
          unread: _unread,
          leftOut: _leftOut,
          page: _page,
          lost: _lost,
          ...catalog
        } = yield* catalogOf(deployment, "none");
        const listed = {
          ...catalog,
          skills: catalog.skills.map(({ name, description }) => ({ name, description })),
        } as AppSkillCatalog & SkillsUnavailable;
        return listed;
      }),
    bundleSkills: (input) =>
      Effect.gen(function* () {
        const deployment = yield* active(input.app);
        if (deployment === undefined) return yield* new StorageError();
        if (deployment.deploying) return yield* notServingFailure(deployment, deployingState);
        const {
          unavailable: _unavailable,
          unread: _unread,
          leftOut: _leftOut,
          page: _page,
          lost: _lost,
          ...catalog
        } = yield* catalogOf(deployment, "all");
        const bundle: AppSkillBundle = {
          ...catalog,
          skills: catalog.skills
            .filter((skill) => skill.failure === undefined)
            .map(({ name, description, files }) => ({
              name,
              description,
              files: Object.entries(files).map(([path, content]) => ({ path, content })),
            })),
        } as AppSkillBundle;
        return bundle;
      }),
    readSkill: (input) =>
      Effect.gen(function* () {
        const deployment = yield* active(input.app);
        if (deployment === undefined) return yield* new StorageError();
        if (deployment.deploying) return yield* notServingFailure(deployment, deployingState);
        const file = input.file ?? "SKILL.md";
        const catalog = yield* catalogOf(deployment, { skill: input.name, file });
        const skill = catalog.skills.find((candidate) => candidate.name === input.name);
        const failure =
          skill === undefined
            ? (catalog.leftOut.find(({ name }) => name === input.name)?.reason ?? catalog.unread)
            : skill.failure;
        if (failure !== undefined) return yield* skillUnread(catalog, failure);
        const document = documentOf(catalog, skill, file);
        if (document === undefined)
          return yield* new AppSkillNotFound({
            app: AppId.make(input.app),
            name: AppSkillName.make(input.name),
            file: SourceFilePath.make(file),
          });
        return document;
      }),
    openSkill: (input, choose) =>
      Effect.gen(function* () {
        const deployment = yield* active(input.app);
        if (deployment === undefined) return yield* new StorageError();
        if (deployment.deploying) return yield* notServingFailure(deployment, deployingState);
        const catalog = yield* catalogOf(deployment, { choose });
        const { page, lost } = catalog;
        if (page === undefined) return undefined;
        if (lost !== undefined) return yield* skillUnread(catalog, lost);
        const skill = catalog.skills.find(({ name }) => name === page.name);
        const document =
          skill?.failure === undefined ? documentOf(catalog, skill, page.file) : undefined;
        if (document !== undefined) return document;
        return yield* skillUnread(
          catalog,
          skill?.failure ??
            catalog.unread ??
            `The skill ${page.name} lists ${page.file}, and its app answered without it.`,
        );
      }),
  };
  const restricted = options.restrict(hosted);
  const servedSlugs = Effect.gen(function* () {
    if (options.owner !== undefined && (yield* ownedIds(options.owner)).length === 0)
      return new Map<string, string>();
    const own = yield* backend.listApps();
    const active = yield* activeIds(
      own.filter((app) => app.activeVersion === null).map((app) => app.id),
    );
    if (active.length === 0) return new Map<string, string>();
    const apps = yield* restricted.listApps({ ids: active.map((row) => AppId.make(row.app)) });
    return new Map(apps.map((app) => [app.id as string, app.slug as string]));
  });
  const servedApps = Effect.gen(function* () {
    const slugs = yield* servedSlugs;
    if (slugs.size === 0) return [];
    const deployments = yield* plane.activeFor([...slugs.keys()]);
    return deployments.flatMap((deployment) => {
      const slug = slugs.get(deployment.app);
      return slug === undefined ? [] : [{ slug, deployment }];
    });
  });
  const appListings = (method: string, field: string, kind: keyof Serves) =>
    Effect.gen(function* () {
      const apps: Array<{ readonly slug: string; readonly deployment: ActiveDeployment }> = [];
      const undeclared: Array<ActiveDeployment> = [];
      for (const served of yield* servedApps) {
        if (served.deployment.mcp_path === null) continue;
        if (declaresNone(served.deployment, kind)) undeclared.push(served.deployment);
        else apps.push(served);
      }
      if (undeclared.length > 0) yield* plane.freshenEachLater(undeclared);
      if (apps.length === 0) return [];
      const identity = yield* options.caller;
      const via = yield* viaOf(undefined);
      return yield* Effect.forEach(
        apps,
        ({ slug, deployment }) =>
          Effect.gen(function* () {
            const items: Array<Readonly<Record<string, unknown>>> = [];
            let cursor: string | undefined;
            for (let page = 0; page < APP_LISTING_PAGES; page++) {
              const result = objectOf(
                yield* askApp(
                  deployment,
                  identity,
                  via,
                  method,
                  cursor === undefined ? {} : { cursor },
                  APP_LISTING_WAIT,
                ),
              );
              const listed = result?.[field];
              if (Array.isArray(listed))
                for (const item of listed) {
                  const found = objectOf(item);
                  if (found !== undefined) items.push(found);
                }
              const next = result?.nextCursor;
              if (typeof next !== "string" || next === cursor) break;
              cursor = next;
            }
            return { app: deployment.app, slug, items };
          }).pipe(
            Effect.catch((failure) =>
              Effect.as(
                failure.code === -32601
                  ? Effect.void
                  : Effect.logWarning(`The app ${slug} did not answer ${method}`, {
                      reason: failure.message,
                    }),
                { app: deployment.app, slug, items: [] },
              ),
            ),
          ),
        { concurrency: 4 },
      );
    });
  const servedAppOf = (slug: string) =>
    Effect.gen(function* () {
      const slugs = yield* servedSlugs;
      const found = [...slugs].find(([, served]) => served === slug)?.[0];
      if (found === undefined) return undefined;
      const deployment = yield* active(found);
      return deployment === undefined ? undefined : { slug, deployment };
    });
  const askServedApp = (
    slug: string,
    method: string,
    params: Readonly<Record<string, unknown>>,
    name?: string,
  ) =>
    Effect.gen(function* () {
      const found = yield* servedAppOf(slug);
      if (found === undefined || found.deployment.mcp_path === null) return undefined;
      const identity = yield* options.caller;
      const via = yield* viaOf(undefined);
      return yield* askApp(
        found.deployment,
        identity,
        via,
        method,
        params,
        APP_ANSWER_WAIT,
        name,
      ).pipe(
        Effect.map((result): NativeAnswer => ({ result: objectOf(result) ?? {} })),
        Effect.catch((failure) =>
          Effect.succeed<NativeAnswer>({
            error: { code: failure.code ?? -32603, message: failure.message },
          }),
        ),
      );
    });
  const declaredNow = Effect.gen(function* () {
    const slugs = yield* servedSlugs;
    if (slugs.size === 0) return [];
    const deployments = yield* plane.pageTools([...slugs.keys()]);
    return deployments.flatMap((deployment) => {
      const slug = slugs.get(deployment.app);
      const tools = deployment.tools.flatMap((tool) =>
        tool.ui === undefined
          ? []
          : [
              {
                name: tool.name,
                ...(tool.title === undefined ? {} : { title: tool.title }),
                description: tool.description,
                inputSchema: tool.inputSchema,
                ...(tool.outputSchema === undefined ? {} : { outputSchema: tool.outputSchema }),
                readOnly: tool.readOnly,
                ui: tool.ui,
              },
            ],
      );
      return slug === undefined || tools.length === 0
        ? []
        : [
            {
              app: deployment.app,
              slug,
              version: deployment.deployment,
              tools,
            },
          ];
    });
  });
  const nativeDeclared = Effect.flatMap(RequestPageTools, (shared) =>
    Effect.gen(function* () {
      if (shared === undefined) return yield* declaredNow;
      const known = shared.declared;
      if (known !== undefined) return yield* known;
      const read = yield* Effect.cached(declaredNow);
      shared.declared = read;
      return yield* read;
    }),
  );
  const isHosted = (app: string) => Effect.map(active(app), (row) => row !== undefined);
  const unavailable = (what: string) => (cause: unknown) =>
    Effect.logWarning(`The app host could not be asked ${what}; today's answer stands`, {
      reason: String(cause),
    });
  const hostedOrToday = (app: string) =>
    Effect.gen(function* () {
      const listed = yield* listing;
      if (todayIn(listed).has(app)) return false;
      if (listed.ids.has(app)) return listed.ids.get(app) !== undefined;
      return yield* isHosted(app).pipe(
        Effect.tapError(unavailable(`whether ${app} is a new-format app`)),
        Effect.tapError(() => noteDeploymentsUnread),
        Effect.orElseSucceed(() => false),
      );
    });
  const hostedUnlessVersioned = (app: string) =>
    Effect.flatMap(options.unversioned?.(app) ?? Effect.succeed(undefined), (unversioned) =>
      unversioned === false ? Effect.succeed(false) : hostedOrToday(app),
    );
  const markedApprovalWhenHosted =
    (app: string) =>
    <A, Failure>(work: Effect.Effect<A, Failure>): Effect.Effect<A, Failure> =>
      work.pipe(
        Effect.tap((result) =>
          typeof result === "object" &&
          result !== null &&
          (result as { readonly status?: unknown }).status === "approval-required"
            ? Effect.map(hostedOrToday(app), (hosted) => {
                if (hosted) newFormatFailure(result);
              })
            : Effect.void,
        ),
      );
  const notToday = (error: unknown) =>
    tagOf(error) === "AppNotDeployed" || tagOf(error) === "VersionNotFound";
  const newFormatUnderAdmit = <A>(
    app: string,
    newFormat: () => Effect.Effect<A, Error>,
  ): Effect.Effect<A, Error> =>
    options.admit === undefined
      ? newFormat()
      : Effect.andThen(options.admit(app), Effect.suspend(newFormat));
  const dispatch = <A, Err>(
    app: string,
    newFormat: () => Effect.Effect<A, Error>,
    today: () => Effect.Effect<A, Err>,
    alsoNotToday: (error: unknown) => boolean = () => false,
  ): Effect.Effect<A, Err | Error> =>
    Effect.gen(function* () {
      if (isServed(yield* listing, app)) return yield* newFormatUnderAdmit(app, newFormat);
      return yield* today().pipe(
        Effect.catchIf(
          (error) => notToday(error) || alsoNotToday(error),
          (error) =>
            Effect.flatMap(hostedOrToday(app), (yes): Effect.Effect<A, Err | Error> =>
              yes ? newFormatUnderAdmit(app, newFormat) : Effect.fail(error),
            ),
        ),
      );
    });
  const savedUnderPins = ({ requestId, invocation }: typeof ToolPending.Type) =>
    Effect.gen(function* () {
      const named = Object.values(invocationAccounts(invocation).user ?? {}).flat();
      if (named.length > 0 || options.pins === undefined) return false;
      if ((yield* options.pins(invocation.app)) === undefined) return false;
      return (yield* plane.approvals.read(requestId))?.app === invocation.app;
    });
  return {
    ...backend,
    hostPicksAccounts: (app) => hostedUnlessVersioned(app).pipe(Effect.orElseSucceed(() => false)),
    ...(relayed === undefined
      ? {
          eventDefinitions: () =>
            Effect.flatMap(backend.listApps(), (apps) => declaredEventTypes(executor, apps)),
        }
      : relayed),
    nativeApps: {
      declared: nativeDeclared,
      visible: Effect.gen(function* () {
        const listed = yield* Effect.forEach(
          yield* nativeDeclared,
          (app) =>
            restricted.listTools({ app: AppId.make(app.app) }).pipe(
              Effect.map((found) => {
                const pageBearing = new Set(app.tools.map((tool) => tool.name));
                return found.items.flatMap((tool) =>
                  pageBearing.has(tool.name) ? [`${app.slug}.${tool.name}`] : [],
                );
              }),
              Effect.orElseSucceed((): ReadonlyArray<string> => []),
            ),
          { concurrency: defaultMcpRuntimeLimits.discoveryConcurrency },
        );
        return new Set(listed.flat()) as ReadonlySet<string>;
      }),
      readPage: ({ slug, uri }) =>
        Effect.gen(function* () {
          const found = yield* servedAppOf(slug);
          if (found === undefined || found.deployment.mcp_path === null) return nativePageNotFound;
          const [pageTools] = yield* plane.pageTools([found.deployment.app]);
          if (
            pageTools === undefined ||
            !pageTools.tools.some((tool) => tool.ui?.resourceUri === uri)
          )
            return nativePageNotFound;
          return yield* askApp(
            found.deployment,
            yield* options.caller,
            "page",
            "resources/read",
            { uri },
            Duration.infinity,
            uri,
            "page",
          ).pipe(
            Effect.map((result): NativePageRead =>
              Option.getOrElse(decodePage(result), () => ({ missing: "unreadable" })),
            ),
            Effect.catch(({ reason, message }) =>
              reason === "host-failed"
                ? Effect.fail(new AppsHostUnavailable({ message }))
                : Effect.succeed<NativePageRead>({
                    missing:
                      reason === "no-server" || reason === "no-resource" ? "not-found" : reason,
                  }),
            ),
          );
        }),
      served: Effect.map(servedApps, (apps) =>
        apps.map(({ slug, deployment }) => ({ app: deployment.app, slug })),
      ),
      resources: appListings("resources/list", "resources", "resources"),
      resourceTemplates: appListings("resources/templates/list", "resourceTemplates", "resources"),
      prompts: appListings("prompts/list", "prompts", "prompts"),
      readResource: ({ slug, uri }) => askServedApp(slug, "resources/read", { uri }, uri),
      getPrompt: ({ slug, name, arguments: args }) =>
        askServedApp(
          slug,
          "prompts/get",
          { name, ...(args === undefined ? {} : { arguments: args }) },
          name,
        ),
      complete: ({ slug, name, argument, context }) =>
        askServedApp(slug, "completion/complete", {
          ref: { type: "ref/prompt", name },
          argument,
          ...(context === undefined ? {} : { context }),
        }),
    },
    describeTool: (input) =>
      Effect.flatMap(hostedOrToday(input.app), (yes) =>
        yes && restricted.describeTool !== undefined
          ? restricted.describeTool(input)
          : Effect.succeed(undefined),
      ),
    acceptsUnlistedTools: (app) =>
      Effect.gen(function* () {
        const listed = yield* listing;
        if (todayIn(listed).has(app)) return false;
        return yield* isHosted(app);
      }).pipe(Effect.orElseSucceed(() => false)),
    listApps: (input) =>
      Effect.gen(function* () {
        const listed = yield* backend.listApps(input);
        const today = todayIn(yield* listing);
        for (const app of listed) if (app.activeVersion !== null) today.add(app.id);
        const unversioned = listed.filter((app) => app.activeVersion === null).map((app) => app.id);
        const found = yield* activeIds(unversioned).pipe(
          Effect.tapError(unavailable("for the apps it serves")),
          Effect.option,
        );
        if (found._tag === "None") return listed;
        const deployments = found.value;
        if (options.listing === "backend") {
          const versions = new Map(deployments.map((active) => [active.app, active.deployment]));
          return listed.map((app) => {
            const version = versions.get(app.id);
            return version === undefined ? app : { ...app, activeVersion: VersionId.make(version) };
          });
        }
        if (deployments.length === 0) return listed;
        const ids = new Set(deployments.map((deployment) => deployment.app));
        const served = yield* restricted
          .listApps({
            ...input,
            ids: deployments.map((deployment) => AppId.make(deployment.app)),
          })
          .pipe(Effect.tapError(unavailable("to list the apps it serves")), Effect.option);
        if (served._tag === "None") return listed;
        return [...listed.filter((app) => !ids.has(app.id)), ...served.value];
      }),
    listAccounts: (input) =>
      dispatch(
        input.app,
        () => restricted.listAccounts(input),
        () => backend.listAccounts(input),
      ),
    listTools: (input, listOptions) =>
      dispatch(
        input.app,
        () => restricted.listTools(input, listOptions),
        () => backend.listTools(input, listOptions),
      ),
    searchableTools: (input, listOptions) =>
      Effect.gen(function* () {
        yield* searchBatchDeployments(listOptions);
        return yield* dispatch(
          input.app,
          () => restricted.searchableTools(input, listOptions),
          () => backend.searchableTools(input, listOptions),
        );
      }),
    callTool: (input, callOptions) => {
      const hostedCall = (
        otherwise: Effect.Effect<ToolCallResult, E | Error>,
      ): Effect.Effect<ToolCallResult, E | Error> =>
        Effect.flatMap(hostedOrToday(input.app), (yes) => {
          if (!yes) return otherwise;
          const work = Effect.andThen(
            options.admit === undefined ? Effect.void : options.admit(input.app),
            Effect.suspend(() => restricted.callTool(input, callOptions)),
          );
          return options.recordCall === undefined ? work : options.recordCall(input, work);
        });
      const hostedFirst = Effect.gen(function* () {
        if (isServed(yield* listing, input.app)) return true;
        if (options.pins === undefined) return false;
        const pins = yield* options.pins(input.app);
        return (
          pins !== undefined &&
          (yield* hostedUnlessVersioned(input.app).pipe(Effect.orElseSucceed(() => false)))
        );
      });
      return markedApprovalWhenHosted(input.app)(
        Effect.gen(function* () {
          const hosted = yield* hostedFirst;
          const routed = hosted
            ? true
            : options.unversioned === undefined
              ? undefined
              : yield* options.unversioned(input.app);
          return routed === true
            ? yield* hostedCall(backend.callTool(input, callOptions))
            : yield* backend
                .callTool(input, callOptions)
                .pipe(Effect.catchIf(notToday, (error) => hostedCall(Effect.fail(error))));
        }),
      );
    },
    listSkills: (input, listOptions) =>
      dispatch(
        input.app,
        () => restricted.listSkills(input, listOptions),
        () => backend.listSkills(input, listOptions),
      ),
    bundleSkills: (input, listOptions) =>
      dispatch(
        input.app,
        () => restricted.bundleSkills(input, listOptions),
        () => backend.bundleSkills(input, listOptions),
      ),
    readSkill: (input) =>
      dispatch(
        input.app,
        () => restricted.readSkill(input),
        () => backend.readSkill(input),
      ),
    openSkill: (input, choose) =>
      dispatch(
        input.app,
        () => restricted.openSkill(input, choose),
        () => backend.openSkill(input, choose),
      ),
    resumeLostQuestion: (caller, requestId) =>
      Effect.gen(function* () {
        const lost = yield* (
          hosted.resumeLostQuestion?.(caller, requestId) ?? Effect.succeed(undefined)
        );
        if (lost === undefined)
          return yield* (
            backend.resumeLostQuestion?.(caller, requestId) ?? Effect.succeed(undefined)
          );
        if (lost.status !== "call") return lost;
        const stored = lostQuestions.has(requestId)
          ? lostQuestions.get(requestId)
          : yield* plane.questions.read(requestId);
        lostQuestions.delete(requestId);
        const resend = stored?.resend ?? null;
        if (stored === undefined || resend === null) return lost;
        const call = {
          app: AppId.make(stored.app),
          tool: ToolName.make(resend.tool),
          input: resend.input as Parameters<McpBackend<Error>["callTool"]>[0]["input"],
        };
        const answered: Progress = {
          tool: { readOnly: resend.readOnly === true },
          ranBefore: true,
        };
        const refused = (error: Error) =>
          Schema.is(AppNotFound)(error)
            ? newFormatFailure(
                new ToolCallFailed({
                  app: call.app,
                  version: VersionId.make(resend.deployment),
                  tool: call.tool,
                  ...notReached(
                    answered,
                    "The app is no longer available to you, so the call did not run.",
                    false,
                  ),
                }),
              )
            : failedAfter(answered)(error);
        return {
          ...lost,
          answer: (response, answerOptions) => {
            const work = Effect.suspend(() =>
              restricted.callTool(call, answerOptions).pipe(
                Effect.provideService(ResumingQuestion, {
                  saved: { id: requestId, response },
                  approved: resend.approved,
                  readOnly: resend.readOnly === true,
                }),
              ),
            );
            const recorded =
              options.recordCall === undefined ? work : options.recordCall(call, work);
            return (
              options.admit === undefined
                ? recorded
                : Effect.andThen(options.admit(stored.app), recorded)
            ).pipe(Effect.mapError(refused));
          },
        } satisfies LostQuestion;
      }),
    authorizeElicitation: (input) =>
      backend.authorizeElicitation(input).pipe(
        Effect.catchIf(
          (error) => error.reason === "forbidden",
          (refused) =>
            Effect.gen(function* () {
              const looked = yield* active(input.app).pipe(
                Effect.tapError(unavailable(`whether ${input.app} is a new-format app`)),
                Effect.option,
              );
              if (looked._tag === "None") return yield* refused;
              const deployment = looked.value;
              if (deployment === undefined) return yield* refused;
              const forbidden = () => new ElicitationFailed({ reason: "forbidden" });
              if (options.admit !== undefined)
                yield* options.admit(input.app).pipe(Effect.mapError(forbidden));
              if (options.authorizeCall !== undefined) {
                const tool = yield* plane
                  .tool(deployment, input.tool)
                  .pipe(Effect.mapError(forbidden));
                yield* options
                  .authorizeCall(input.app, {
                    name: ToolName.make(input.tool),
                    readOnly: tool?.readOnly ?? false,
                  })
                  .pipe(Effect.mapError(forbidden));
              }
              const asked = yield* AskedAccounts;
              if (asked === undefined) return;
              const now = yield* linkedPins(input.app).pipe(
                Effect.mapError(() => new ElicitationFailed({ reason: "transport" })),
              );
              if (asked !== pinsKey(now))
                return yield* new ElicitationFailed({ reason: "unavailable" });
            }),
        ),
      ),
    resumeInvocation: (request, response, resumeOptions) =>
      markedApprovalWhenHosted(request.invocation.app)(
        Effect.gen(function* () {
          const newFormat = () => {
            const work = restricted.resumeInvocation(request, response, resumeOptions);
            return options.recordResume === undefined
              ? work
              : options.recordResume(request.requestId, work);
          };
          if (yield* savedUnderPins(request))
            return yield* newFormatUnderAdmit(request.invocation.app, newFormat);
          return yield* dispatch(
            request.invocation.app,
            newFormat,
            () => backend.resumeInvocation(request, response, resumeOptions),
            (error) => tagOf(error) === "ToolApprovalNotFound",
          );
        }),
      ),
  };
};

export type { ControlPlane };

const nativeAppsOf = (extended: Record<string, unknown>) =>
  extended["nativeApps"] as NativeApps<Error> | undefined;

export const appsHostNativeApps = (
  gateway: Effect.Effect<Record<string, unknown>, unknown>,
): NativeApps<Error> => ({
  declared: Effect.flatMap(
    gateway,
    (extended) => nativeAppsOf(extended)?.declared ?? Effect.succeed([]),
  ).pipe(Effect.orElseSucceed(() => [])),
  visible: Effect.flatMap(
    gateway,
    (extended) => nativeAppsOf(extended)?.visible ?? Effect.succeed(new Set<string>()),
  ).pipe(Effect.orElseSucceed((): ReadonlySet<string> => new Set<string>())),
  readPage: (input) =>
    Effect.flatMap(
      gateway,
      (extended) => nativeAppsOf(extended)?.readPage(input) ?? Effect.succeed(nativePageNotFound),
    ).pipe(Effect.mapError((error) => (error instanceof Error ? error : new StorageError()))),
  served: Effect.flatMap(gateway, (extended) => {
    const native = nativeAppsOf(extended);
    return native === undefined ? Effect.succeed([]) : native.served;
  }).pipe(
    Effect.orElseSucceed((): ReadonlyArray<{ readonly app: string; readonly slug: string }> => []),
  ),
  resources: listingOf(gateway, (native) => native.resources),
  resourceTemplates: listingOf(gateway, (native) => native.resourceTemplates),
  prompts: listingOf(gateway, (native) => native.prompts),
  readResource: (input) => answerOf(gateway, (native) => native.readResource(input)),
  getPrompt: (input) => answerOf(gateway, (native) => native.getPrompt(input)),
  complete: (input) => answerOf(gateway, (native) => native.complete(input)),
});

const listingOf = (
  gateway: Effect.Effect<Record<string, unknown>, unknown>,
  list: (native: NativeApps<Error>) => Effect.Effect<ReadonlyArray<NativeListing>, Error>,
) =>
  Effect.flatMap(gateway, (extended) => {
    const native = nativeAppsOf(extended);
    return native === undefined ? Effect.succeed([]) : list(native);
  }).pipe(Effect.orElseSucceed((): ReadonlyArray<NativeListing> => []));

const answerOf = (
  gateway: Effect.Effect<Record<string, unknown>, unknown>,
  ask: (native: NativeApps<Error>) => Effect.Effect<NativeAnswer | undefined, Error>,
) =>
  Effect.flatMap(gateway, (extended) => {
    const native = nativeAppsOf(extended);
    return native === undefined ? Effect.succeed(undefined) : ask(native);
  }).pipe(Effect.orElseSucceed(() => undefined));
