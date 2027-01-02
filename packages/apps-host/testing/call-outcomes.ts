import { CurrentMcpCall, ElicitationRequestId, type McpBackend } from "@executor-js/mcp";
import {
  AppId,
  AppNotDeployed,
  AppNotFound,
  StorageError,
  ToolName,
  type Executor,
} from "@executor-js/sdk/core";
import { Data, Effect, Schema } from "effect";
import {
  AnswerLost,
  AppHostFailed,
  AppHostUnanswered,
  PlatformStopped,
  platformStops,
} from "../src/contracts/host-api.ts";
import { AppsHostPlane } from "../src/node/executor.ts";
import { appsHostBackend } from "../src/node/gateway.ts";
import { StoredQuestion, type recordApproval, type recordQuestion } from "../src/node/storage.ts";

const app = AppId.make("app_notes");
const caller = { user: { id: "ada" }, organization: { id: "acme" } };
export const commandHint = "Executor did not pass NOTES_TOKEN to the command.";

class ListingFailed extends Data.TaggedError("ListingFailed")<{ readonly message: string }> {}

type Answer = (attempt: number, ask: () => void) => Effect.Effect<unknown, unknown>;

interface CallEnding {
  readonly ran: boolean;
  readonly answer: Answer;
  readonly answers?: true;
  readonly needsSetup?: { readonly reason: string; readonly message: string };
  readonly unlisted?: true;
  readonly pinsLost?: true;
  readonly resumed?: "found" | "unreadable";
  readonly kindUnsaved?: true;
  readonly kindNow?: "reads" | "writes";
  readonly deployedSince?: true;
  readonly admission?: "unreadable" | "withdrawn";
  readonly asksAgain?: "later" | "at once";
  readonly perMember?: true;
  readonly unsent?: true;
  readonly linksLost?: true;
  readonly approved?: true;
}

const stoppedBy =
  (stop: ConstructorParameters<typeof PlatformStopped>[0]): Answer =>
  () =>
    Effect.fail(new PlatformStopped(stop));
const answered =
  (result: Record<string, unknown>): Answer =>
  () =>
    Effect.succeed({ isError: true, ...result });

const asksThen =
  (stop: ConstructorParameters<typeof PlatformStopped>[0]): Answer =>
  (attempt, ask) =>
    attempt === 1 ? Effect.sync(ask) : Effect.fail(new PlatformStopped(stop));
const notSent: Answer = () => Effect.die(new Error("the call was sent"));

const endings = {
  "the tool answers with an error": {
    ran: true,
    answer: answered({ content: [{ type: "text", text: "The notebook is closed today." }] }),
  },
  "the tool answers with a declared failure": {
    ran: true,
    answer: answered({
      content: [],
      structuredContent: { _tag: "Closed", message: "The notebook is closed today.", status: 409 },
    }),
  },
  "the MCP server fails the call": {
    ran: true,
    answer: () => Effect.fail(new Error("Internal error")),
  },
  "the MCP server fails the call at length": {
    ran: true,
    answer: () => Effect.fail(new Error("Internal error. ".repeat(1_000))),
  },
  "the app host fails the call": {
    ran: true,
    answer: () => Effect.fail(new AppHostFailed("The app host failed the call.")),
  },
  "the app host does not answer": {
    ran: true,
    answer: () => Effect.fail(new AppHostUnanswered("The app host did not answer this call.")),
  },
  "the answer is lost": {
    ran: true,
    answer: () => Effect.fail(new AnswerLost(200, "call_1", "reset")),
  },
  "the app host restarts": { ran: true, answer: stoppedBy(platformStops.restarted()) },
  "the CPU limit stops it": { ran: true, answer: stoppedBy(platformStops.cpu(30_000)) },
  "the platform stops it": { ran: true, answer: stoppedBy(platformStops.platform(9, "CPU", "?")) },
  "no first response arrives": {
    ran: true,
    answer: stoppedBy(platformStops.firstResponse("The app did not start answering in 60 s.")),
  },
  "it had begun elsewhere": { ran: true, answer: stoppedBy(platformStops.begunElsewhere()) },
  "the app is stopped": { ran: true, answer: stoppedBy(platformStops.appStopped("A deploy")) },
  "the tool asks and nobody can answer": {
    ran: true,
    answer: (_attempt, ask) => Effect.sync(ask),
  },
  "the rest is not started after a question": {
    ran: true,
    answers: true,
    answer: asksThen(platformStops.notStarted("reset")),
  },
  "the version changes after a question": {
    ran: true,
    answers: true,
    answer: asksThen(platformStops.versionChanged()),
  },
  "the app is suspended after a question": {
    ran: true,
    answers: true,
    answer: asksThen(platformStops.organizationNotNamed()),
  },
  "the call's record is not written after a question": {
    ran: true,
    answers: true,
    answer: asksThen(platformStops.notRecorded("full")),
  },
  "the app's database is full after a question": {
    ran: true,
    answers: true,
    answer: asksThen(platformStops.refused("The app's database is full.")),
  },
  "storage fails after a question": {
    ran: true,
    answers: true,
    pinsLost: true,
    answer: (_attempt, ask) => Effect.sync(ask),
  },
  "the platform stops it, and a second send is not started": {
    ran: true,
    answer: (attempt) =>
      Effect.fail(
        new PlatformStopped(
          attempt === 1 ? platformStops.platform(9, "CPU", "?") : platformStops.notStarted("reset"),
        ),
      ),
  },
  "the answer is lost, and a second send is not started": {
    ran: true,
    answer: (attempt) =>
      Effect.fail(
        attempt === 1
          ? new AnswerLost(200, "call_1", "reset")
          : new PlatformStopped(platformStops.notStarted("reset")),
      ),
  },
  "a person answers, and the rest is not started": {
    ran: true,
    resumed: "found",
    answer: stoppedBy(platformStops.notStarted("reset")),
  },
  "a person answers while the app is being deployed": {
    ran: true,
    resumed: "found",
    needsSetup: { reason: "deploying", message: "A new version of this app is being deployed." },
    answer: notSent,
  },
  "a person answers, and storage fails": { ran: true, resumed: "unreadable", answer: notSent },
  "a person answers, and storage fails before the app is reached": {
    ran: true,
    resumed: "found",
    admission: "unreadable",
    answer: notSent,
  },
  "a person answers after losing access to the app": {
    ran: true,
    resumed: "found",
    admission: "withdrawn",
    answer: notSent,
  },
  "a person answers after a new version is deployed": {
    ran: true,
    resumed: "found",
    deployedSince: true,
    kindNow: "reads",
    answer: notSent,
  },
  "a person answers after a new version is deployed, and storage fails": {
    ran: true,
    resumed: "unreadable",
    deployedSince: true,
    kindNow: "reads",
    answer: notSent,
  },
  "a person answers after the tool is listed as one that reads, and the rest is not started": {
    ran: true,
    resumed: "found",
    kindNow: "reads",
    answer: stoppedBy(platformStops.notStarted("reset")),
  },
  "a person answers after the tool is listed as one that reads, and storage fails": {
    ran: true,
    resumed: "unreadable",
    kindNow: "reads",
    answer: notSent,
  },
  "a person answers after the tool is listed as one that reads, and it answers with an error": {
    ran: true,
    resumed: "found",
    kindNow: "reads",
    answer: answered({ content: [{ type: "text", text: "The notebook is closed today." }] }),
  },
  "a person answers after the tool is listed as one that writes, and it answers with an error": {
    ran: true,
    resumed: "found",
    kindNow: "writes",
    answer: answered({ content: [{ type: "text", text: "The notebook is closed today." }] }),
  },
  "a person answers a second question after the tool is listed as one that reads, and the rest is not started":
    {
      ran: true,
      resumed: "found",
      asksAgain: "later",
      kindNow: "reads",
      answer: stoppedBy(platformStops.notStarted("reset")),
    },
  "a person answers two questions asked at once after the tool is listed as one that reads, and the rest is not started":
    {
      ran: true,
      resumed: "found",
      asksAgain: "at once",
      kindNow: "reads",
      answer: stoppedBy(platformStops.notStarted("reset")),
    },
  "a person answers after the tool is listed as one that writes, and storage fails before it is sent":
    {
      ran: true,
      resumed: "found",
      kindNow: "writes",
      unsent: true,
      linksLost: true,
      answer: notSent,
    },
  "a person answers after the tool is listed as one that writes, and the rest is not started": {
    ran: true,
    resumed: "found",
    kindNow: "writes",
    unsent: true,
    answer: stoppedBy(platformStops.notStarted("reset")),
  },
  "a person approves after an answer, and the rest is not started": {
    ran: true,
    resumed: "found",
    approved: true,
    answer: stoppedBy(platformStops.notStarted("reset")),
  },
  "the answer is lost before and after a question": {
    ran: true,
    answers: true,
    answer: (attempt, ask) =>
      attempt === 2
        ? Effect.sync(ask)
        : attempt < 4
          ? Effect.fail(new AnswerLost(200, `call_${attempt}`, "reset"))
          : Effect.die(new Error("the call was sent a fourth time")),
  },
  "a tool listed for each member answers with an error": {
    ran: true,
    perMember: true,
    answer: answered({ content: [{ type: "text", text: "The notebook is closed today." }] }),
  },
  "a person answers after a tool listed for each member is listed as one that reads, and the rest is not started":
    {
      ran: true,
      resumed: "found",
      perMember: true,
      kindNow: "reads",
      answer: stoppedBy(platformStops.notStarted("reset")),
    },
  "a person answers a question saved without the tool's kind, and the rest is not started": {
    ran: true,
    resumed: "found",
    kindUnsaved: true,
    answer: stoppedBy(platformStops.notStarted("reset")),
  },
  "it is not started": { ran: false, answer: stoppedBy(platformStops.notStarted("reset")) },
  "the version changes first": { ran: false, answer: stoppedBy(platformStops.versionChanged()) },
  "the app is suspended": { ran: false, answer: stoppedBy(platformStops.organizationNotNamed()) },
  "the app's database is full": {
    ran: false,
    answer: stoppedBy(platformStops.refused("The app's database is full.")),
  },
  "the app host is not running": { ran: false, answer: () => Effect.fail(new StorageError()) },
  "the app is being deployed": {
    ran: false,
    needsSetup: { reason: "deploying", message: "A new version of this app is being deployed." },
    answer: notSent,
  },
  "the tools cannot be listed": {
    ran: false,
    unlisted: true,
    answer: notSent,
  },
} satisfies Record<string, CallEnding>;
export type Ending = keyof typeof endings;
export const endingNames = Object.keys(endings) as ReadonlyArray<Ending>;

const asking = (key: string) => ({
  [key]: {
    method: "elicitation/create",
    params: {
      mode: "form",
      message: `Which ${key}?`,
      requestedSchema: { type: "object", properties: { [key]: { type: "string" } } },
    },
  },
});
const askedFor = (...keys: ReadonlyArray<string>) => ({
  result: {
    resultType: "input_required",
    inputRequests: Object.assign({}, ...keys.map(asking)) as Record<string, unknown>,
  },
});

const storedApproval = (row: Parameters<typeof recordApproval>[0] | undefined) =>
  row && { ...row, revision: row.revision ?? null, expired: false };

export const callEndingWith = (ending: Ending, readOnly: boolean) =>
  Effect.gen(function* () {
    const {
      ran,
      answer,
      answers,
      needsSetup,
      unlisted,
      pinsLost,
      resumed,
      kindUnsaved,
      kindNow,
      deployedSince,
      admission,
      asksAgain,
      perMember,
      unsent,
      linksLost,
      approved,
    }: CallEnding = endings[ending];
    let attempts = 0;
    let saved: unknown;
    let answering = false;
    let claimed = false;
    let approval: Parameters<typeof recordApproval>[0] | undefined;
    const asked = asksAgain === "at once" ? askedFor("day", "hour") : askedFor("day");
    let questionsLeft = resumed === undefined ? 0 : asksAgain === "later" ? 2 : 1;
    const deployment = {
      id: "dpl_notes",
      app,
      owner: "organization:acme",
      build: "build_notes",
      per_member: perMember === true,
      mcp_path: "/mcp",
      listed_at: new Date(0),
    };
    const tool = {
      name: "write",
      description: "Writes a note",
      inputSchema: { type: "object" },
      readOnly,
      approval: "per-call",
    };
    const activeNow = () =>
      answering
        ? {
            ...deployment,
            id: deployedSince === true ? "dpl_newer" : deployment.id,
            needs_setup: needsSetup ?? null,
          }
        : { ...deployment, needs_setup: resumed === undefined ? (needsSetup ?? null) : null };
    const toolNow = () =>
      answering && kindNow !== undefined ? { ...tool, readOnly: kindNow === "reads" } : tool;
    const question = Effect.suspend(() => Schema.decodeUnknownEffect(StoredQuestion)(saved));
    const allowed = () =>
      Promise.resolve(
        Response.json({
          jsonrpc: "2.0",
          id: 1,
          result: {
            approval: answering && approved === true ? "ask" : "allow",
            revision: "1",
          },
        }),
      );
    const plane = {
      active: () => Effect.sync(activeNow),
      freshen: () => Effect.succeed(false),
      freshenLater: () => Effect.void,
      relist: () => Effect.fail(new ListingFailed({ message: "The app did not answer." })),
      memberTool: () => Effect.sync(toolNow),
      tool: () => Effect.sync(() => (unlisted === true ? undefined : toolNow())),
      host: Effect.succeed({
        fetchFor: () => allowed,
        records: () => Effect.succeed({ ok: true, value: true }),
      }),
      links: () =>
        Effect.suspend(() =>
          answering && linksLost === true ? Effect.fail(new StorageError()) : Effect.succeed([]),
        ),
      approvals: {
        record: (row: Parameters<typeof recordApproval>[0]) =>
          Effect.sync(() => {
            approval = row;
          }),
        read: () => Effect.sync(() => (claimed ? undefined : storedApproval(approval))),
        claim: () =>
          Effect.sync(() => {
            const stored = claimed ? undefined : storedApproval(approval);
            claimed = true;
            return stored;
          }),
      },
      questions: {
        record: (row: Parameters<typeof recordQuestion>[0]) =>
          Effect.sync(() => {
            const { readOnly: kind, ...resend } = { ...row.resend };
            saved = {
              id: row.id,
              app: row.app,
              origin: row.origin,
              caller: row.caller,
              caller_user: row.callerUser,
              caller_organization: row.callerOrganization,
              resend: kindUnsaved === true ? resend : { ...resend, readOnly: kind },
              expired: false,
            };
          }),
        read: () => question,
        claim: () =>
          answering && resumed === "unreadable" ? Effect.fail(new StorageError()) : question,
      },
      commandHint: () => Effect.succeed(commandHint),
      callTool: (
        _app: string,
        _path: string,
        _caller: unknown,
        _call: unknown,
        onMessage: (message: unknown) => void,
      ) =>
        Effect.suspend(() =>
          questionsLeft-- > 0
            ? Effect.sync(() => onMessage(asked))
            : answer(++attempts, () => onMessage(asked)),
        ),
    };
    const startBackend = () =>
      appsHostBackend(
        Object.assign({} as Executor, {
          apps: { list: () => Effect.succeed([]) },
          [AppsHostPlane]: plane,
        }),
        {
          callTool: () => Effect.fail(new AppNotDeployed({ app })),
          resumeInvocation: () => Effect.fail(new AppNotDeployed({ app })),
        } as unknown as McpBackend<Error>,
        {
          restrict: (restricted) => restricted,
          caller: Effect.succeed(caller),
          admit: () =>
            !answering || admission === undefined
              ? Effect.void
              : Effect.fail(
                  admission === "withdrawn" ? new AppNotFound({ app }) : new StorageError(),
                ),
          ...(pinsLost === true
            ? {
                pins: () =>
                  Effect.suspend(() =>
                    attempts > 0
                      ? Effect.fail(new StorageError())
                      : Effect.succeed({ by: "ada", accounts: [] }),
                  ),
              }
            : {}),
        },
      );
    const call = { app, tool: ToolName.make("write"), input: {} };
    const whereAnswersAreLost = <A, E>(work: Effect.Effect<A, E>) =>
      work.pipe(
        Effect.provideService(CurrentMcpCall, {
          caller: "session",
          approval: "ask",
          origin: "call",
          audience: "model",
          path: "tools.notes.write",
          stopping: () => false,
          insist: () => {},
          askedWith: () => {},
          ask: () => Effect.interrupt,
        }),
        Effect.exit,
      );
    const canAnswer = { elicitation: () => Effect.interrupt };
    const answerSaved = Effect.gen(function* () {
      const { id } = yield* question;
      const lost = yield* Effect.fromNullishOr(
        yield* Effect.fromNullishOr(startBackend().resumeLostQuestion).pipe(
          Effect.flatMap((resume) => resume("session", ElicitationRequestId.make(id))),
        ),
      );
      if (lost.status !== "call") return yield* Effect.die(new Error(lost.status));
      return lost.answer({ action: "accept", content: { day: "today" } }, canAnswer);
    });
    if (resumed !== undefined) {
      yield* whereAnswersAreLost(startBackend().callTool(call, canAnswer));
      answering = true;
      if (asksAgain !== undefined) {
        const first = yield* question;
        yield* whereAnswersAreLost(yield* answerSaved);
        const second = yield* question;
        if (second.id === first.id) return yield* Effect.die(new Error("no second question"));
      }
      const wrote = !readOnly || (kindNow === "writes" && unsent !== true) || kindUnsaved === true;
      if (approved !== true) return { failure: yield* Effect.flip(yield* answerSaved), ran, wrote };
      const pending = yield* yield* answerSaved;
      if (pending.status !== "approval-required")
        return yield* Effect.die(new Error(`no approval was asked for: ${pending.status}`));
      const resumedCall = startBackend().resumeInvocation(
        pending,
        { action: "accept", content: {} },
        canAnswer,
      );
      return {
        failure: yield* Effect.flip(
          Effect.flatMap(resumedCall, (ended) =>
            ended.status === "failed" && ended.reason === "execution-failed"
              ? Effect.fail(ended.error)
              : Effect.die(new Error(`the approved call ended as ${ended.status}`)),
          ),
        ),
        ran,
        wrote,
      };
    }
    const failure = yield* Effect.flip(
      startBackend().callTool(
        call,
        answers === true
          ? { elicitation: () => Effect.succeed({ action: "accept", content: { day: "today" } }) }
          : undefined,
      ),
    );
    return { failure, ran, wrote: !readOnly };
  });
