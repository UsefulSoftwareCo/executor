import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Context, Effect, Exit, FileSystem, Layer, Schedule, Scope } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { createServer } from "node:net";
type Result<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly error: { readonly reason: string; readonly message: string } };
interface QueryResult {
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<unknown>>;
  readonly truncated: boolean;
  readonly rowsRead: number;
}
interface Invocation {
  readonly id: string;
  readonly startedAt: number;
  readonly outcome: string;
  readonly durationMs?: number;
  readonly errorMessage: string | null;
  readonly start?: string | null;
  readonly startMs?: number | null;
}
interface RecordedError {
  readonly tag: string | null;
  readonly message: string;
  readonly detail: unknown;
}
interface RunRow {
  readonly key?: string;
  readonly forUser?: string | null;
  readonly callerUser?: string | null;
  readonly status: string;
  readonly payload: unknown;
  readonly endedAt: number | null;
  readonly executions: number;
  readonly generation: number;
  readonly error: RecordedError | null;
}
interface StepSummary {
  readonly generation: number;
  readonly attempts: number;
  readonly replays: number;
  readonly status: string;
}
interface TraceView {
  readonly invocation: { readonly id: string } | null;
  readonly spans: ReadonlyArray<{
    readonly name: string;
    readonly spanId: string;
    readonly parentSpanId: string | null;
    readonly replayed?: boolean;
    readonly folded?: number;
  }>;
  readonly logs: ReadonlyArray<{
    readonly message: ReadonlyArray<unknown>;
    readonly spanId?: string | null;
  }>;
  readonly focused: boolean;
  readonly folded?: number;
}

type RunWithSteps = { readonly run: RunRow; readonly steps: ReadonlyArray<StepSummary> };

const workerdBin = "packages/apps-next/node_modules/.bin/workerd";

const freePort = Effect.callback<number>((resume) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    server.close(() => resume(Effect.succeed(port)));
  });
});

class Harness extends Context.Service<Harness, { readonly origin: string }>()(
  "e2e/apps-host-records/Harness",
) {
  static readonly layer = Layer.effect(
    Harness,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const fs = yield* FileSystem.FileSystem;
      const client = yield* HttpClient.HttpClient;
      const directory = yield* fs.makeTempDirectory({ prefix: "apps-host-records-" });
      const port = yield* freePort;
      const origin = `http://127.0.0.1:${port}`;
      yield* spawner.string(
        ChildProcess.make("node", [
          "packages/apps-host/testing/prepare-records.ts",
          directory,
          String(port),
        ]),
      );
      const scope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
      yield* spawner
        .spawn(
          ChildProcess.make("sh", [
            "-c",
            `exec "$0" serve "$1" --experimental >> "$2/workerd.log" 2>&1`,
            workerdBin,
            `${directory}/config.capnp`,
            directory,
          ]),
        )
        .pipe(Scope.provide(scope), Effect.orDie);
      yield* client.execute(HttpClientRequest.get(`${origin}/size`)).pipe(
        Effect.flatMap((response) =>
          response.status === 200 ? Effect.void : Effect.fail("not ready"),
        ),
        Effect.timeout("1 second"),
        Effect.retry({ schedule: Schedule.spaced("100 millis"), times: 100 }),
        Effect.orDie,
      );
      return { origin };
    }),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

const post = <A = unknown>(path: string, body: unknown, object = "records") =>
  Effect.gen(function* () {
    const { origin } = yield* Harness;
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      HttpClientRequest.post(`${origin}${path}?object=${object}`).pipe(
        HttpClientRequest.bodyText(JSON.stringify(body), "application/json"),
      ),
    );
    const value = (yield* response.json) as { value?: A; thrown?: string };
    if (value.thrown !== undefined) return yield* Effect.die(new Error(value.thrown));
    return value.value as A;
  }).pipe(Effect.orDie);

const records = <A = unknown>(
  object: string,
  method: string,
  args: ReadonlyArray<unknown>,
  now?: number,
) => post<A>("/records", { method, args, ...(now === undefined ? {} : { now }) }, object);

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-11-27T09:00:00Z");

const invocation = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  kind: "tool",
  name: "archive_all",
  via: "agent",
  callerUser: "u1",
  callerOrg: "local",
  reference: `call_${id}`,
  traceId: `trace-${id}`,
  version: "dpl_v1",
  startedAt: T0,
  durationMs: 12,
  outcome: "ok",
  statusCode: 200,
  errorTag: null,
  errorMessage: null,
  bytesOut: 120,
  ...overrides,
});

const nanos = (ms: number) => `${BigInt(ms) * 1_000_000n}`;
const span = (
  traceId: string,
  spanId: string,
  parentSpanId: string | null,
  name: string,
  startMs: number,
  ms: number,
  status = "ok",
  attributes: Record<string, unknown> = {},
) => ({
  traceId,
  spanId,
  parentSpanId,
  name,
  kind: "internal",
  startTime: nanos(startMs),
  endTime: nanos(startMs + ms),
  status,
  attributes,
  events: [],
});

const wf = (executionId: string) => ({ kind: "workflow", workflow: "Digest", executionId });
const query = (sql: string, overrides: Record<string, unknown> = {}) => ({
  sql,
  maxRows: 500,
  maxBytes: 256 * 1024,
  maxCellChars: 4000,
  ...overrides,
});

layer(Harness.layer, { excludeTestServices: true })("app host records on workerd", (it) => {
  it.effect(
    "keeps the host's record of each call, and answers the fixed question about calls",
    () =>
      Effect.gen(function* () {
        const o = "calls";
        yield* records(o, "invocation", [invocation("a")]);
        yield* records(o, "invocation", [
          invocation("b", {
            callerUser: "u2",
            startedAt: T0 + 1,
            outcome: "crashed",
            errorTag: "Error",
            errorMessage: "x".repeat(5000),
          }),
        ]);
        yield* records(o, "invocation", [
          invocation("c", { startedAt: T0 + 2, outcome: "tool_error" }),
        ]);
        yield* records(o, "invocation", [
          invocation("d", {
            kind: "wake",
            name: "wake",
            via: "alarm",
            callerUser: null,
            startedAt: T0 + 3,
            outcome: "cut_off",
          }),
        ]);

        yield* records(o, "invocation", [
          invocation("e", {
            kind: "wake",
            name: "wake",
            via: "alarm",
            callerUser: null,
            startedAt: T0 + 4,
            outcome: "refused",
            errorTag: "WakeLimit",
          }),
        ]);
        const all = yield* records<ReadonlyArray<Invocation>>(o, "calls", [{}]);
        expect(all.map((call) => call.id)).toEqual(["e", "d", "c", "b", "a"]);
        const failed = yield* records<ReadonlyArray<Invocation>>(o, "calls", [
          { outcome: "failed" },
        ]);
        expect(failed.map((call) => call.id)).toEqual(["e", "d", "c", "b"]);
        const mine = yield* records<ReadonlyArray<Invocation>>(o, "calls", [{ callerUser: "u2" }]);
        expect(mine.map((call) => call.id)).toEqual(["b"]);
        expect(mine[0]?.errorMessage?.length).toBe(1001);
        const wakes = yield* records<ReadonlyArray<Invocation>>(o, "calls", [{ kind: "wake" }]);
        expect(wakes.map((call) => [call.id, call.outcome])).toEqual([
          ["e", "refused"],
          ["d", "cut_off"],
        ]);
        const page = yield* records<ReadonlyArray<Invocation>>(o, "calls", [{ limit: 2 }]);
        const next = yield* records<ReadonlyArray<Invocation>>(o, "calls", [
          { limit: 2, before: page[1]?.startedAt },
        ]);
        expect([...page, ...next].map((call) => call.id)).toEqual(["e", "d", "c", "b"]);
        yield* records(o, "invocation", [
          invocation("f", { startedAt: T0 + 5, reference: "4f1c0d2e9a8b7c6d5e4f3a2b1c0d9e8f" }),
        ]);
        const referenced = yield* records<ReadonlyArray<Invocation>>(o, "calls", [
          { reference: "4f1c0d2e9a8b7c6d5e4f3a2b1c0d9e8f" },
        ]);
        expect(
          referenced.map((call) => call.id),
          "a call's printed reference finds its row",
        ).toEqual(["f"]);
        expect(
          yield* records(o, "undelivered", ["f", 200, T0 + 100]),
          "an answered call the caller never got",
        ).toBe(true);
        expect(
          yield* records(o, "undelivered", ["d", 200, T0 + 100]),
          "a call cut off is not answered, so it is left as it is",
        ).toBe(false);
        expect(yield* records(o, "undelivered", ["nowhere", 200, T0 + 100])).toBe(false);
        const lost = yield* records<ReadonlyArray<Invocation>>(o, "calls", [
          { reference: "4f1c0d2e9a8b7c6d5e4f3a2b1c0d9e8f" },
        ]);
        expect(lost[0]).toMatchObject({
          outcome: "undelivered",
          errorTag: "AnswerNotDelivered",
          errorMessage: "The app answered (HTTP 200), but the answer did not reach the caller.",
        });
        const failedNow = yield* records<ReadonlyArray<Invocation>>(o, "calls", [
          { outcome: "failed" },
        ]);
        expect(
          failedNow.map((call) => call.id),
          "it counts as a failure",
        ).toContain("f");
      }),
  );

  it.effect(
    "a row left running when its instance went away ends: from the gateway's answer, as undelivered, as unknown when nothing is known, and never past the ceiling",
    () =>
      Effect.gen(function* () {
        const o = "handed-over";
        const open = (id: string, startedAt: number) =>
          invocation(id, {
            startedAt,
            durationMs: 0,
            outcome: "running",
            statusCode: null,
            bytesOut: null,
          });
        yield* records(o, "invocation", [open("answered", T0)]);
        yield* records(o, "invocation", [open("failed", T0 + 1)]);
        yield* records(o, "invocation", [open("lost", T0 + 2)]);
        yield* records(o, "invocation", [
          invocation("closed", { startedAt: T0 + 3, durationMs: 40 }),
        ]);
        yield* records(o, "invocation", [open("orphan", T0 + 4)]);
        yield* records(o, "invocation", [open("old", T0 - 2 * 60 * 60_000)]);
        yield* records(o, "invocation", [
          { ...open("streaming", T0 - 2 * 60 * 60_000), statusCode: 200 },
        ]);
        expect(
          yield* records(o, "answered", ["answered", "ok", 200, 1_234]),
          "the gateway's answer ends a running row",
        ).toBe(true);
        expect(yield* records(o, "answered", ["failed", "tool_error", 200, 50])).toBe(true);
        expect(
          yield* records(o, "answered", ["closed", "tool_error", 500, 1]),
          "a row its instance closed itself is left as it is",
        ).toBe(false);
        expect(
          yield* records(o, "answered", ["answered", "tool_error", 500, 1]),
          "and so is a row already answered",
        ).toBe(false);
        expect(
          yield* records(o, "undelivered", ["lost", 200, T0 + 2 + 900]),
          "a lost answer is marked over a row still running, and answers that whether it ran is not known",
        ).toBe(false);
        yield* records(o, "closeUnanswered", [T0 + 10, 60 * 60_000]);
        const streaming = yield* records<ReadonlyArray<Invocation>>(o, "calls", [
          { outcome: "running" },
        ]);
        expect(
          streaming.map((row) => row.id),
          "a call whose response started is not ended by the first-response ceiling",
        ).toContain("streaming");
        yield* records(o, "closeRunning", [
          "AppHostRestarted",
          "restarted",
          T0 + 30,
          T0 - 60 * 60_000,
        ]);
        yield* records(o, "closeRunning", [
          "AppHostReplaced",
          "replaced",
          T0 + 20,
          T0 + 10,
          "unknown",
        ]);
        const rows = yield* records<ReadonlyArray<Invocation>>(o, "calls", [{}]);
        const byId = new Map(rows.map((row) => [row.id, row]));
        expect(byId.get("answered")).toMatchObject({
          outcome: "ok",
          statusCode: 200,
          durationMs: 1_234,
        });
        expect(byId.get("failed")).toMatchObject({ outcome: "tool_error", durationMs: 50 });
        expect(byId.get("closed")).toMatchObject({ outcome: "ok", durationMs: 40 });
        expect(byId.get("lost")).toMatchObject({
          outcome: "undelivered",
          statusCode: 200,
          durationMs: 900,
          errorTag: "AnswerNotDelivered",
        });
        expect(byId.get("orphan"), "a sweep that may not know says so").toMatchObject({
          outcome: "unknown",
          errorTag: "AppHostReplaced",
          durationMs: 16,
        });
        expect(byId.get("streaming"), "the sweep once the copy is known gone").toMatchObject({
          outcome: "cut_off",
          errorTag: "AppHostRestarted",
        });
        expect(
          byId.get("old"),
          "a row with no response past the ceiling is no longer running",
        ).toMatchObject({
          outcome: "unknown",
          errorTag: "OutcomeUnknown",
          errorMessage:
            "The app host that ran this call was replaced before it recorded how the call ended, so whether it finished is not known. The caller's own answer says what it got.",
        });
        expect(rows.filter((row) => row.outcome === "running")).toEqual([]);
        const failed = yield* records<ReadonlyArray<Invocation>>(o, "calls", [
          { outcome: "failed" },
        ]);
        expect(
          failed.map((row) => row.id).sort(),
          "unknown is not counted as a failure; cut_off is",
        ).toEqual(["failed", "lost", "streaming"]);
        const unknown = yield* records<ReadonlyArray<Invocation>>(o, "calls", [
          { outcome: "unknown" },
        ]);
        expect(unknown.map((row) => row.id)).toEqual(["orphan", "old"]);
      }),
  );

  it.effect(
    "an approval's waiting row ends when it is answered: approved beside the call that ran, or denied as the one row of a declined attempt",
    () =>
      Effect.gen(function* () {
        const o = "approvals";
        const asked = (id: string, approval: string, startedAt: number) =>
          invocation(id, {
            startedAt,
            durationMs: 0,
            outcome: "awaiting_approval",
            statusCode: null,
            approval,
          });
        yield* records(o, "invocation", [asked("q1", "apr_yes", T0)]);
        yield* records(o, "invocation", [asked("q2", "apr_no", T0 + 10)]);
        yield* records(o, "invocation", [asked("q3", "apr_open", T0 + 20)]);
        yield* records(o, "invocation", [
          invocation("ran", { startedAt: T0 + 4_000, outcome: "running", approval: "apr_yes" }),
        ]);
        yield* records(o, "invocation", [
          invocation("ran", { startedAt: T0 + 4_000, outcome: "ok", approval: "apr_yes" }),
        ]);
        yield* records(o, "invocation", [
          invocation("no", {
            startedAt: T0 + 2_010,
            durationMs: 0,
            outcome: "denied",
            statusCode: null,
            approval: "apr_no",
          }),
        ]);
        yield* records(o, "invocation", [
          invocation("refused", {
            startedAt: T0 + 30,
            durationMs: 0,
            outcome: "denied",
            statusCode: null,
            approval: "apr_alone",
          }),
        ]);
        const byApproval = (approval: string) =>
          Effect.map(records<ReadonlyArray<Invocation>>(o, "calls", [{ approval }]), (rows) =>
            rows.map((row) => [row.id, row.outcome, row.durationMs]),
          );
        expect(yield* byApproval("apr_yes")).toEqual([
          ["ran", "ok", 12],
          ["q1", "approved", 4_000],
        ]);
        expect(yield* byApproval("apr_no"), "the denial folds into the wait").toEqual([
          ["q2", "denied", 2_000],
        ]);
        expect(yield* byApproval("apr_open"), "a question not yet answered still waits").toEqual([
          ["q3", "awaiting_approval", 0],
        ]);
        expect(yield* byApproval("apr_alone"), "a denial with no wait is its own row").toEqual([
          ["refused", "denied", 0],
        ]);
        const failed = yield* records<ReadonlyArray<Invocation>>(o, "calls", [
          { outcome: "failed" },
        ]);
        expect(failed, "approved and denied are not failures").toEqual([]);
        yield* records(o, "closeExpiredApprovals", [
          T0 + 20 + 15 * 60_000 + 61_000,
          15 * 60_000 + 60_000,
        ]);
        expect(
          yield* byApproval("apr_open"),
          "a question nobody answered ends as denied once it has expired",
        ).toEqual([["q3", "denied", 15 * 60_000 + 61_000]]);
        const expired = yield* records<ReadonlyArray<Invocation>>(o, "calls", [
          { approval: "apr_open" },
        ]);
        expect(expired[0]?.errorMessage).toBe(
          "Nobody answered this approval before it expired, so the call did not run.",
        );
      }),
  );

  it.effect(
    "a run's member is the app's word, recorded once apart from its caller, and a manager finds a member's runs by it",
    () =>
      Effect.gen(function* () {
        const o = "for-user";
        const run = wf;
        yield* records(o, "ingest", [
          {
            spans: [],
            logs: [],
            runs: [
              { run: run("asha"), status: "running", time: T0, forUser: "user_asha" },
              { run: run("bo"), status: "running", time: T0 + 1, forUser: "user_bo" },
              { run: run("bo"), status: "failed", time: T0 + 2, forUser: "user_someone_else" },
              { run: run("nobody"), status: "running", time: T0 + 3 },
              { run: run("odd"), status: "running", time: T0 + 4, forUser: 42 },
              { run: run("empty"), status: "running", time: T0 + 5, forUser: "" },
              { run: run("late"), status: "running", time: T0 + 6 },
              { run: run("late"), status: "sleeping", time: T0 + 7, forUser: "user_late" },
            ],
          },
          { version: "dpl_v1" },
        ]);
        const all = yield* records<ReadonlyArray<RunRow>>(o, "runs", [{}]);
        const member = new Map(all.map((row) => [row.key, [row.forUser, row.callerUser]]));
        expect(member.get("workflow:Digest:asha")).toEqual(["user_asha", null]);
        expect(member.get("workflow:Digest:bo"), "recorded once, never changed").toEqual([
          "user_bo",
          null,
        ]);
        expect(member.get("workflow:Digest:nobody")).toEqual([null, null]);
        expect(member.get("workflow:Digest:odd"), "a value that is not a string is none").toEqual([
          null,
          null,
        ]);
        expect(member.get("workflow:Digest:empty")).toEqual([null, null]);
        expect(member.get("workflow:Digest:late"), "the first update that names one").toEqual([
          "user_late",
          null,
        ]);
        const bos = yield* records<ReadonlyArray<RunRow>>(o, "runs", [{ forUser: "user_bo" }]);
        expect(bos.map((row) => [row.key, row.status])).toEqual([["workflow:Digest:bo", "failed"]]);
        yield* records(o, "invocation", [
          invocation("bo-call", { traceId: "T-bo-call", callerUser: "user_bo", startedAt: T0 + 8 }),
        ]);
        yield* records(o, "ingest", [
          {
            spans: [],
            logs: [],
            runs: [
              { run: run("bo-started"), status: "running", time: T0 + 9, traceId: "T-bo-call" },
            ],
          },
          { version: "dpl_v1" },
        ]);
        const readableByBo = yield* records<ReadonlyArray<RunRow>>(o, "runs", [
          { readableBy: "user_bo" },
        ]);
        expect(
          readableByBo.map((row) => row.key).sort(),
          "a member reads the runs marked for them and the runs their calls started, nothing else",
        ).toEqual(["workflow:Digest:bo", "workflow:Digest:bo-started"]);
      }),
  );

  it.effect("says whether a call found the app loaded or loaded it, and how long a load took", () =>
    Effect.gen(function* () {
      const o = "starts";
      yield* records(o, "invocation", [invocation("cold", { start: "cold", startMs: 412.6 })]);
      yield* records(o, "invocation", [
        invocation("warm", { startedAt: T0 + 1, start: "warm", startMs: 30 }),
      ]);
      yield* records(o, "invocation", [invocation("unknown", { startedAt: T0 + 2 })]);
      const all = yield* records<ReadonlyArray<Invocation>>(o, "calls", [{}]);
      expect(all.map((call) => [call.id, call.start, call.startMs])).toEqual([
        ["unknown", null, null],
        ["warm", "warm", null],
        ["cold", "cold", 413],
      ]);
      const cold = yield* records<ReadonlyArray<Invocation>>(o, "calls", [{ start: "cold" }]);
      expect(cold.map((call) => call.id)).toEqual(["cold"]);
      const asked = yield* records<Result<QueryResult>>(o, "query", [
        "SELECT start, count(*), max(start_ms) FROM records_invocations GROUP BY start ORDER BY start",
      ]);
      if (!asked.ok) return yield* Effect.die(asked.error.message);
      expect(asked.value.rows).toEqual([
        [null, 1, null],
        ["cold", 1, 413],
        ["warm", 1, null],
      ]);
    }),
  );

  it.effect(
    "stores a batch's spans as one row per trace, and returns a trace or one span's subtree",
    () =>
      Effect.gen(function* () {
        const o = "traces";
        yield* records(o, "invocation", [invocation("t", { traceId: "T1" })]);
        yield* records(o, "ingest", [
          {
            spans: [
              span("T1", "s3", "s2", "GET", T0 + 5, 300, "ok", {
                "url.full": "https://api.github.com/search/issues?q=x",
                "http.response.status_code": 200,
              }),
              span("T1", "s2", "s1", "gather", T0 + 2, 400, "error"),
              span("T1", "s1", null, "POST /mcp", T0, 420, "error"),
              span("T1", "s4", "s1", "summarise", T0 + 410, 5),
            ],
            logs: [
              {
                time: T0 + 6,
                level: "Info",
                message: ["asking github"],
                annotations: {},
                traceId: "T1",
                spanId: "s3",
              },
              {
                time: T0 + 7,
                level: "Info",
                message: ["runner started"],
                annotations: {},
                traceId: null,
                spanId: null,
              },
            ],
            dropped: 3,
          },
          { version: "dpl_v1", invocation: "t" },
        ]);
        const rows = yield* records<Result<QueryResult>>(o, "query", [
          "SELECT trace_id, part, root, span_count, log_count, status FROM records_traces ORDER BY trace_id",
        ]);
        if (!rows.ok) return yield* Effect.die(rows.error.message);
        const byTrace = rows.value.rows.map((row) => row.slice(1));
        expect(byTrace).toContainEqual([1, "POST /mcp", 4, 1, "error"]);
        expect(rows.value.rows.length).toBe(3);
        expect(rows.value.rows.filter((row) => String(row[0]).startsWith("dropped-")).length).toBe(
          1,
        );

        const whole = yield* records<TraceView>(o, "trace", ["T1"]);
        expect(whole.spans.map((s) => s.name)).toEqual(["POST /mcp", "gather", "GET", "summarise"]);
        expect(whole.invocation?.id).toBe("t");
        const focused = yield* records<TraceView>(o, "trace", ["T1", { span: "gather" }]);
        expect(focused.focused).toBe(true);
        expect(focused.spans.map((s) => s.name)).toEqual(["gather", "GET"]);
        expect(focused.logs.map((l) => l.message[0])).toEqual(["asking github"]);
        yield* records(o, "ingest", [
          { spans: [span("T1", "s5", "s1", "post", T0 + 500, 3)], logs: [] },
          { version: "dpl_v2" },
        ]);
        const again = yield* records<TraceView>(o, "trace", ["T1"]);
        expect(again.spans.length).toBe(5);
      }),
  );

  it.effect(
    "folds the workflow engine's spans into the step that owns them, marks replays, and shows every span on request",
    () =>
      Effect.gen(function* () {
        const o = "folding";
        yield* records(o, "ingest", [
          {
            spans: [
              span("T2", "run", null, "Workflow/Digest.run", T0, 900),
              span("T2", "client", "run", "Workflow/Digest.client.activity", T0 + 1, 400),
              span("T2", "g1", "client", "gather", T0 + 2, 300, "error", {
                "workflow.replayed": false,
              }),
              span("T2", "server", "g1", "Workflow/Digest.activity", T0 + 3, 290),
              span("T2", "get", "server", "GET", T0 + 4, 200),
              span("T2", "clock", "g1", "WorkflowEngine.scheduleClock", T0 + 305, 1),
              span("T2", "book", "run", "sqlite", T0 + 306, 1, "ok", {
                "db.query.text": "INSERT OR IGNORE INTO apps_runs (workflow) VALUES (?)",
              }),
              span("T2", "own", "run", "sqlite", T0 + 307, 1, "ok", {
                "db.query.text": "SELECT time_zone FROM time_zones",
              }),
              span("T2", "g2", "run", "gather", T0 + 800, 1, "error", {
                "workflow.replayed": true,
              }),
            ],
            logs: [
              {
                time: T0 + 5,
                level: "Info",
                message: ["inside the step's rpc"],
                annotations: {},
                traceId: "T2",
                spanId: "server",
              },
            ],
          },
          { version: "dpl_v1" },
        ]);
        const plain = yield* records<TraceView>(o, "trace", ["T2"]);
        expect(plain.spans.map((s) => [s.name, s.parentSpanId, s.replayed, s.folded])).toEqual([
          ["Workflow/Digest.run", null, false, 2],
          ["gather", "run", false, 2],
          ["GET", "g1", false, 0],
          ["sqlite", "run", false, 0],
          ["gather", "run", true, 0],
        ]);
        expect(plain.folded).toBe(4);
        expect(plain.logs[0]?.spanId).toBe("g1");
        const full = yield* records<TraceView>(o, "trace", ["T2", { full: true }]);
        expect(full.spans.length).toBe(9);
        expect(full.folded).toBe(0);
        const focused = yield* records<TraceView>(o, "trace", ["T2", { span: "gather" }]);
        expect(focused.spans.map((s) => s.name)).toEqual(["gather", "GET"]);
        expect(focused.folded).toBe(2);
      }),
  );

  it.effect(
    "follows a workflow run through its updates and counts real step attempts apart from replays",
    () =>
      Effect.gen(function* () {
        const o = "runs";
        yield* records(o, "invocation", [
          invocation("start", { callerUser: "u7", traceId: "T-start" }),
        ]);
        const error = {
          tag: "DigestError",
          message: 'Expected string at ["items"][1]["body"]',
          detail: { step: "gather" },
        };
        const step = (attempt: number, status: string, replayed: boolean, start: number) => ({
          run: { workflow: "Digest", executionId: "e1" },
          step: "gather",
          attempt,
          status,
          replayed,
          error: status === "error" ? error : null,
          startTime: start,
          durationMs: replayed ? 0 : 20,
          traceId: "T-start",
        });
        yield* records(o, "ingest", [
          {
            spans: [],
            logs: [],
            runs: [
              {
                run: wf("e1"),
                status: "running",
                time: T0,
                payload: { userId: "user_linus" },
                traceId: "T-start",
              },
              { run: wf("e1"), status: "sleeping", time: T0 + 10, wakeAt: T0 + 8 * 3600_000 },
            ],
          },
          { version: "dpl_v1" },
        ]);
        yield* records(o, "ingest", [
          {
            spans: [],
            logs: [],
            runs: [
              { run: wf("e1"), status: "running", time: T0 + 8 * 3600_000 },
              { run: wf("e1"), status: "failed", time: T0 + 8 * 3600_000 + 200, error },
            ],
            steps: [1, 2, 3, 4, 5].map((attempt) =>
              step(attempt, "error", false, T0 + 8 * 3600_000 + attempt * 20),
            ),
          },
          { version: "dpl_v2" },
        ]);
        const listed = yield* records<ReadonlyArray<RunRow>>(o, "runs", [{ status: "failed" }]);
        expect(listed).toHaveLength(1);
        expect(listed[0]).toMatchObject({
          kind: "workflow",
          name: "Digest",
          status: "failed",
          payload: { userId: "user_linus" },
          callerUser: "u7",
          executions: 2,
          generation: 1,
          versionStarted: "dpl_v1",
          versionLast: "dpl_v2",
          error,
          wakeAt: null,
        });
        const one = yield* records<RunWithSteps>(o, "run", [wf("e1")]);
        expect(one.steps).toEqual([
          expect.objectContaining({
            step: "gather",
            generation: 1,
            attempts: 5,
            replays: 0,
            status: "error",
            error,
          }),
        ]);

        yield* records(o, "ingest", [
          {
            spans: [],
            logs: [],
            steps: [1, 2, 3].map((attempt) =>
              step(attempt, "error", true, T0 + 9 * 3600_000 + attempt),
            ),
          },
          { version: "dpl_v2" },
        ]);
        const replayed = yield* records<RunWithSteps>(o, "run", [wf("e1")]);
        expect(replayed.steps[0]).toMatchObject({ attempts: 5, replays: 3 });

        yield* records(o, "ingest", [
          {
            spans: [],
            logs: [],
            runs: [
              { run: wf("e1"), status: "running", time: T0 + 24 * 3600_000 },
              { run: wf("e1"), status: "completed", time: T0 + 24 * 3600_000 + 50 },
            ],
            steps: [{ ...step(1, "ok", false, T0 + 24 * 3600_000 + 1), error: null }],
          },
          { version: "dpl_v4" },
        ]);
        const rerun = yield* records<RunWithSteps>(o, "run", [wf("e1")]);
        expect(rerun.run).toMatchObject({
          status: "completed",
          generation: 2,
          versionLast: "dpl_v4",
          error: null,
          payload: { userId: "user_linus" },
        });
        expect(rerun.steps.map((s) => [s.generation, s.attempts, s.status])).toEqual([
          [1, 5, "error"],
          [2, 1, "ok"],
        ]);
      }),
  );

  it.effect("keeps a large payload's size only, and counts a scheduled slot's attempts", () =>
    Effect.gen(function* () {
      const o = "slots";
      yield* records(o, "ingest", [
        {
          spans: [],
          logs: [],
          runs: [
            { run: wf("big"), status: "running", time: T0, payload: { blob: "x".repeat(5000) } },
          ],
        },
        { version: "dpl_v1" },
      ]);
      const big = yield* records<RunWithSteps>(o, "run", [wf("big")]);
      expect(big.run.payload).toEqual({ truncated: true, bytes: 5011 });

      const slot = { kind: "scheduled", job: "tick", slot: "2026-11-27T09:00:00.000Z" };
      const failure = { tag: null, message: "job failed on purpose", detail: null };
      yield* records(o, "ingest", [
        {
          spans: [],
          logs: [],
          runs: [1, 2, 3].flatMap((i) => [
            { run: slot, status: "running", time: T0 + i * 1000 },
            { run: slot, status: "retrying", time: T0 + i * 1000 + 5, error: failure },
          ]),
        },
        { version: "dpl_v1" },
      ]);
      const listed = yield* records<ReadonlyArray<RunRow>>(o, "runs", [{ kind: "scheduled" }]);
      expect(listed[0]).toMatchObject({
        name: "tick",
        status: "retrying",
        executions: 3,
        error: failure,
        endedAt: null,
      });
      yield* records(o, "ingest", [
        { spans: [], logs: [], runs: [{ run: slot, status: "cancelled", time: T0 + 9000 }] },
        { version: "dpl_v1" },
      ]);
      const cancelled = yield* records<RunWithSteps>(o, "run", [slot]);
      expect(cancelled.run).toMatchObject({
        status: "cancelled",
        endedAt: T0 + 9000,
        executions: 3,
      });
    }),
  );

  it.effect(
    "a batch handed over twice, as when a push was stored but its answer was lost, shows each span and log line once in its trace",
    () =>
      Effect.gen(function* () {
        const o = "twice";
        const trace = "a".repeat(32);
        const span = {
          traceId: trace,
          spanId: "b".repeat(16),
          parentSpanId: null,
          name: "add_note",
          kind: "internal",
          startTime: String(BigInt(T0) * 1_000_000n),
          endTime: String(BigInt(T0 + 5) * 1_000_000n),
          status: "ok",
          attributes: {},
        };
        const log = {
          time: T0 + 1,
          level: "Info",
          message: ["added"],
          annotations: {},
          traceId: trace,
          spanId: span.spanId,
        };
        const batch = { spans: [span], logs: [log] };
        yield* records(o, "ingest", [batch, { version: "dpl_v1" }]);
        yield* records(o, "ingest", [batch, { version: "dpl_v1" }]);
        const view = yield* records<{
          readonly spans: ReadonlyArray<{ readonly spanId: string }>;
          readonly logs: ReadonlyArray<unknown>;
        }>(o, "trace", [trace]);
        expect(view.spans.map((s) => s.spanId)).toEqual([span.spanId]);
        expect(view.logs).toHaveLength(1);
      }),
  );

  it.effect(
    "a late batch's older update of a run does not undo the run's newer status, and still fills the payload it carried",
    () =>
      Effect.gen(function* () {
        const o = "late";
        yield* records(o, "ingest", [
          {
            spans: [],
            logs: [],
            runs: [{ run: wf("late"), status: "sleeping", time: T0 + 2000, wakeAt: T0 + 60_000 }],
          },
          { version: "dpl_v1" },
        ]);
        yield* records(o, "ingest", [
          {
            spans: [],
            logs: [],
            runs: [
              { run: wf("late"), status: "running", time: T0 + 1000, payload: { id: "late" } },
            ],
          },
          { version: "dpl_v1" },
        ]);
        const late = yield* records<RunWithSteps>(o, "run", [wf("late")]);
        expect(late.run).toMatchObject({ status: "sleeping", payload: { id: "late" } });
      }),
  );

  it.effect("a rerun's run names its new generation's trace, and every step names its own", () =>
    Effect.gen(function* () {
      const o = "generations";
      const stepOf = (generationTrace: string, at: number) => ({
        run: { workflow: "Digest", executionId: "g" },
        step: "gather",
        attempt: 1,
        status: "ok",
        replayed: false,
        error: null,
        startTime: at,
        durationMs: 5,
        traceId: generationTrace,
      });
      yield* records(o, "ingest", [
        {
          spans: [],
          logs: [],
          runs: [
            { run: wf("g"), status: "running", time: T0, traceId: "trace-one" },
            { run: wf("g"), status: "completed", time: T0 + 10 },
          ],
          steps: [stepOf("trace-one", T0 + 1)],
        },
        { version: "v" },
      ]);
      yield* records(o, "ingest", [
        {
          spans: [],
          logs: [],
          runs: [
            { run: wf("g"), status: "running", time: T0 + 100, traceId: "trace-two" },
            { run: wf("g"), status: "completed", time: T0 + 110 },
          ],
          steps: [{ ...stepOf("trace-two", T0 + 101) }],
        },
        { version: "v" },
      ]);
      const found = yield* records<{
        readonly run: { readonly traceId: string | null; readonly generation: number };
        readonly steps: ReadonlyArray<{
          readonly generation: number;
          readonly trace: string | null;
        }>;
      }>(o, "run", ["workflow:Digest:g"]);
      expect(found.run).toMatchObject({ generation: 2, traceId: "trace-two" });
      expect(found.steps.map((step) => [step.generation, step.trace])).toEqual([
        [1, "trace-one"],
        [2, "trace-two"],
      ]);
    }),
  );

  it.effect(
    "prunes by age, keeps failures longer, and deletes no more than its budget at once",
    () =>
      Effect.gen(function* () {
        const o = "prune";
        for (let i = 0; i < 6; i++)
          yield* records(o, "invocation", [invocation(`ok${i}`, { startedAt: T0 + i })]);
        yield* records(o, "invocation", [invocation("bad", { startedAt: T0, outcome: "error" })]);
        yield* records(o, "ingest", [
          { spans: [], logs: [], runs: [{ run: wf("old"), status: "completed", time: T0 }] },
          { version: "v" },
        ]);
        const count = (table: string) =>
          Effect.map(
            records<Result<QueryResult>>(o, "query", [`SELECT count(*) AS n FROM ${table}`]),
            (r: Result<QueryResult>) => (r.ok ? r.value.rows[0]?.[0] : r.error.message),
          );

        expect(yield* records(o, "prune", [], T0 + 29 * DAY)).toEqual({ deleted: 0, more: false });
        expect(yield* records(o, "prune", [4], T0 + 31 * DAY)).toEqual({ deleted: 4, more: true });
        expect(yield* records(o, "prune", [4], T0 + 31 * DAY)).toEqual({ deleted: 2, more: false });
        expect(yield* count("records_invocations")).toBe(1);
        expect(yield* count("records_runs")).toBe(1);
        expect(yield* records(o, "prune", [], T0 + 91 * DAY)).toEqual({ deleted: 2, more: false });
        expect(yield* count("records_invocations")).toBe(0);
        expect(yield* count("records_runs")).toBe(0);
      }),
  );

  it.effect(
    "prunes a run by when it ended, never by its last update, and leaves a tombstone for a removed workflow run or trace for 30 days",
    () =>
      Effect.gen(function* () {
        const o = "tombstones";
        yield* records(o, "ingest", [
          {
            spans: [span("T3", "s1", null, "POST /mcp", T0, 5)],
            logs: [],
            runs: [
              { run: wf("asleep"), status: "running", time: T0 },
              { run: wf("asleep"), status: "sleeping", time: T0 + 1, wakeAt: T0 + 400 * DAY },
              { run: wf("done"), status: "running", time: T0 },
              { run: wf("done"), status: "completed", time: T0 + 2 },
              { run: wf("kept"), status: "running", time: T0 },
              { run: wf("kept"), status: "completed", time: T0 + 3 },
              { run: wf("kept"), status: "completed", time: T0 + 4, stateCleared: true },
            ],
          },
          { version: "v" },
        ]);
        const kept = yield* records<{
          readonly run: { readonly stateClearedAt: number | null; readonly status: string };
        }>(o, "run", ["workflow:Digest:kept"]);
        expect(kept.run).toMatchObject({ status: "completed", stateClearedAt: T0 + 4 });
        yield* records(o, "prune", [], T0 + 91 * DAY);
        const asleep = yield* records<{ readonly run: { readonly status: string } } | undefined>(
          o,
          "run",
          ["workflow:Digest:asleep"],
        );
        expect(asleep?.run.status, "a run asleep for 91 days keeps its record").toBe("sleeping");
        expect((yield* records(o, "run", ["workflow:Digest:done"])) ?? null).toBeNull();
        expect(yield* records(o, "removed", ["run", "workflow:Digest:done"])).toEqual({
          kind: "run",
          id: "workflow:Digest:done",
          endedAt: T0 + 2,
          removedAt: T0 + 91 * DAY,
          reason: "period",
        });
        expect(yield* records(o, "removed", ["trace", "T3"])).toMatchObject({
          kind: "trace",
          id: "T3",
          endedAt: T0 + 5,
          reason: "period",
        });
        expect(
          (yield* records(o, "removed", ["run", "workflow:Digest:asleep"])) ?? null,
        ).toBeNull();
        expect(yield* records(o, "trims", [])).toMatchObject({
          calls: 0,
          traces: 0,
          lastAt: null,
          oldestCall: null,
          oldestTrace: null,
        });
        yield* records(o, "prune", [], T0 + 122 * DAY);
        expect((yield* records(o, "removed", ["run", "workflow:Digest:done"])) ?? null).toBeNull();
      }),
  );

  it.effect(
    "trims to the size cap in one order across calls, traces and ended runs: every ordinary success oldest first, then failures, never anything still running, each trim counted and answered as trimmed",
    () =>
      Effect.gen(function* () {
        const o = "cap";
        const size = Effect.gen(function* () {
          const { origin } = yield* Harness;
          const client = yield* HttpClient.HttpClient;
          const response = yield* client.execute(
            HttpClientRequest.get(`${origin}/size?object=${o}`),
          );
          return ((yield* response.json) as { bytes: number }).bytes;
        }).pipe(Effect.orDie);
        const padding = "x".repeat(2_000);
        const fill = (from: number, count: number) =>
          records(o, "ingest", [
            {
              spans: Array.from({ length: count }, (_, i) => [
                span(`ok-${from + i}`, "s", null, "tools/call ping", T0 + from + i, 2, "ok", {
                  padding,
                }),
                span(`bad-${from + i}`, "s", null, "tools/call ping", T0 + from + i, 2, "error", {
                  padding,
                }),
              ]).flat(),
              logs: [],
              runs:
                from === 0
                  ? [
                      {
                        run: wf("still-going"),
                        status: "sleeping",
                        time: T0,
                        wakeAt: T0 + 400 * DAY,
                      },
                    ]
                  : [],
            },
            { version: "v" },
          ]);
        for (let from = 0; from < 400; from += 100) yield* fill(from, 100);
        const slot = { kind: "scheduled", job: "tick", slot: "2026-09-28T09:00:00.000Z" };
        yield* records(o, "ingest", [
          {
            spans: [
              span("going-trace", "s", null, "Workflow/Long.run", T0 - 2 * DAY, 2, "ok", {
                padding,
              }),
              span("running-call", "s", null, "tools/call slow", T0 - 2 * DAY, 2, "ok", {
                padding,
              }),
            ],
            logs: [],
            runs: [
              { run: slot, status: "running", time: T0 - 60 * DAY },
              { run: slot, status: "completed", time: T0 - 60 * DAY + 5 },
              { run: wf("old-failure"), status: "running", time: T0 - 60 * DAY },
              {
                run: wf("old-failure"),
                status: "failed",
                time: T0 - 60 * DAY + 5,
                error: { _tag: "Boom", message: "on purpose" },
              },
              { run: wf("done-with-steps"), status: "running", time: T0 - 3 * DAY },
              { run: wf("done-with-steps"), status: "completed", time: T0 - 3 * DAY + 50 },
              {
                run: wf("going-with-trace"),
                status: "running",
                time: T0 - 2 * DAY,
                traceId: "going-trace",
              },
            ],
            steps: [1, 2].map((attempt) => ({
              run: { workflow: "Digest", executionId: "done-with-steps" },
              step: "gather",
              attempt,
              status: "ok",
              replayed: false,
              error: null,
              startTime: T0 - 3 * DAY + attempt,
              durationMs: 20,
              traceId: null,
            })),
          },
          { version: "v" },
        ]);
        yield* records(o, "invocation", [
          invocation("slow", {
            startedAt: T0 - 2 * DAY,
            outcome: "running",
            traceId: "running-call",
          }),
        ]);
        yield* records(o, "ingest", [
          {
            spans: [span("declared-0", "s", null, "tools/call fails", T0, 2, "ok", { padding })],
            logs: [],
          },
          { version: "v" },
        ]);
        yield* records(o, "invocation", [
          invocation("declared", { startedAt: T0, outcome: "tool_error", traceId: "declared-0" }),
        ]);
        for (let i = 0; i < 200; i++)
          yield* records(o, "invocation", [
            invocation(`call-${i}`, { startedAt: T0 + i, outcome: i % 2 === 0 ? "ok" : "error" }),
          ]);
        const before = yield* size;
        const cap = Math.floor(before * 0.6);
        const started = Date.now();
        let rounds = 0;
        while (rounds < 50) {
          rounds += 1;
          yield* post("/records", { method: "prune", args: [], now: T0 + DAY, maxBytes: cap }, o);
          if ((yield* size) <= cap) break;
        }
        const elapsedMs = Date.now() - started;
        const after = yield* size;
        const count = (sql: string) =>
          Effect.map(records<Result<QueryResult>>(o, "query", [sql]), (r: Result<QueryResult>) =>
            r.ok ? Number(r.value.rows[0]?.[0]) : Number.NaN,
          );
        const ok = yield* count(
          "SELECT count(DISTINCT trace_id) FROM records_traces WHERE status = 'ok'",
        );
        const bad = yield* count(
          "SELECT count(DISTINCT trace_id) FROM records_traces WHERE status = 'error'",
        );
        const trims = yield* records<{
          readonly calls: number;
          readonly traces: number;
          readonly runs: number;
          readonly oldestTrace: number | null;
          readonly nothingLeftToTrim: boolean;
        }>(o, "trims", []);
        const held = (key: string) =>
          Effect.map(
            records<{ readonly run: { readonly status: string } } | null>(o, "run", [key]),
            (found) => found?.run.status ?? null,
          );
        const stepsLeft = yield* count(
          "SELECT count(*) FROM records_steps WHERE run = 'workflow:Digest:done-with-steps'",
        );
        const firstGone = yield* records(o, "removed", ["trace", "ok-0"]);
        expect(
          (yield* records(o, "trace", ["ok-0"])) ?? null,
          "a trimmed trace is not shown as an empty one",
        ).toBeNull();
        const failedKept = yield* records(o, "trace", ["bad-0"]);
        const run = yield* records<{ readonly run: { readonly status: string } } | null>(o, "run", [
          "workflow:Digest:still-going",
        ]);
        yield* Effect.logInfo(
          JSON.stringify({ before, cap, after, rounds, elapsedMs, ok, bad, trims }),
        );
        expect(after, `under the cap of ${cap} after ${rounds} rounds`).toBeLessThanOrEqual(cap);
        expect(bad, "failures outlive ordinary successes of the same age").toBeGreaterThan(ok);
        expect(firstGone).toMatchObject({ kind: "trace", id: "ok-0", reason: "cap" });
        expect(failedKept, "the failure of the same age is still held").not.toBeNull();
        expect(
          (yield* records(o, "trace", ["declared-0"])) ?? null,
          "a declared failure (a tool error with an ok root span) counts as a failure",
        ).not.toBeNull();
        expect(run?.run.status, "a run still going is never trimmed").toBe("sleeping");
        expect(
          yield* records(o, "removed", ["run", "scheduled:tick:2026-09-28T09:00:00.000Z"]),
          "a 60-day-old successful scheduled run goes before yesterday's trace",
        ).toMatchObject({ kind: "run", endedAt: T0 - 60 * DAY + 5, reason: "cap" });
        expect(yield* held("workflow:Digest:done-with-steps"), "an ended workflow run").toBeNull();
        expect(stepsLeft, "its steps go with it").toBe(0);
        expect(
          yield* held("workflow:Digest:old-failure"),
          "a failed run outlives ordinary successes, even newer ones",
        ).toBe("failed");
        expect(yield* held("workflow:Digest:going-with-trace")).toBe("running");
        expect(
          (yield* records(o, "trace", ["going-trace"])) ?? null,
          "the trace of a run still going is kept",
        ).not.toBeNull();
        expect(
          (yield* records(o, "trace", ["running-call"])) ?? null,
          "the trace of a call still going is kept",
        ).not.toBeNull();
        expect(
          yield* count("SELECT count(*) FROM records_invocations WHERE id = 'slow'"),
          "a call still going is kept",
        ).toBe(1);
        expect(trims.traces).toBeGreaterThan(0);
        expect(trims.runs).toBe(2);
        expect(trims.oldestTrace).not.toBeNull();
        expect(trims.nothingLeftToTrim).toBe(false);
      }),
  );

  it.effect(
    "over the cap with everything left still running: nothing is trimmed, health says so, and calls go on being recorded",
    () =>
      Effect.gen(function* () {
        const o = "cap-running";
        const padding = "x".repeat(2_000);
        yield* records(o, "ingest", [
          {
            spans: Array.from({ length: 50 }, (_, i) =>
              span(`r-${i}`, "s", null, "tools/call slow", T0 + i, 2, "ok", { padding }),
            ),
            logs: [],
            runs: [
              { run: wf("asleep"), status: "sleeping", time: T0, wakeAt: T0 + 400 * DAY },
              {
                run: { kind: "scheduled", job: "tick", slot: "2026-11-27T09:00:00.000Z" },
                status: "running",
                time: T0,
              },
            ],
          },
          { version: "v" },
        ]);
        for (let i = 0; i < 50; i++)
          yield* records(o, "invocation", [
            invocation(`slow-${i}`, { startedAt: T0 + i, outcome: "running", traceId: `r-${i}` }),
          ]);
        yield* post("/records", { method: "prune", args: [], now: T0 + DAY, maxBytes: 1 }, o);
        const trims = yield* records<{
          readonly bytes: number;
          readonly capBytes: number;
          readonly calls: number;
          readonly traces: number;
          readonly runs: number;
          readonly nothingLeftToTrim: boolean;
        }>(o, "trims", []);
        expect(trims).toMatchObject({
          capBytes: 1,
          calls: 0,
          traces: 0,
          runs: 0,
          nothingLeftToTrim: true,
        });
        expect(trims.bytes).toBeGreaterThan(trims.capBytes);
        yield* records(o, "invocation", [invocation("later", { startedAt: T0 + DAY })]);
        const calls = yield* records<ReadonlyArray<Invocation>>(o, "calls", [{}]);
        expect(
          calls.map((call) => call.id),
          "a call is still recorded while over the cap",
        ).toContain("later");
        yield* post("/records", { method: "prune", args: [], now: T0 + DAY, maxBytes: 1 }, o);
        const after = yield* records<{
          readonly calls: number;
          readonly nothingLeftToTrim: boolean;
        }>(o, "trims", []);
        expect(after, "once that call has ended it is the first thing trimmed").toMatchObject({
          calls: 1,
          nothingLeftToTrim: true,
        });
      }),
  );

  it.effect(
    "a tombstone takes under 200 bytes, and tombstones are held to a tenth of the cap, oldest removed first",
    () =>
      Effect.gen(function* () {
        const o = "tombstone-size";
        const size = Effect.gen(function* () {
          const { origin } = yield* Harness;
          const client = yield* HttpClient.HttpClient;
          const response = yield* client.execute(
            HttpClientRequest.get(`${origin}/size?object=${o}`),
          );
          return ((yield* response.json) as { bytes: number }).bytes;
        }).pipe(Effect.orDie);
        yield* records(o, "trims", []);
        const empty = yield* size;
        const n = 10_000;
        yield* post(
          "/host-sql",
          {
            setup: [
              `INSERT INTO records_removed (kind, id, ended_at, removed_at, reason)
               WITH RECURSIVE k(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM k WHERE i < ${n - 1})
               SELECT CASE WHEN i % 2 = 0 THEN 'trace' ELSE 'run' END,
                      CASE WHEN i % 2 = 0 THEN lower(hex(randomblob(16)))
                           ELSE 'workflow:Digest:' || lower(hex(randomblob(16))) END,
                      ${T0} + i, ${T0 + DAY} + i, 'cap' FROM k`,
            ],
            query: query("SELECT count(*) FROM records_removed"),
          },
          o,
        );
        const full = yield* size;
        const each = (full - empty) / n;
        yield* Effect.logInfo(JSON.stringify({ empty, full, each }));
        expect(each, "bytes per tombstone").toBeLessThan(200);
        const cap = (n / 2) * 200 * 10;
        yield* post("/records", { method: "prune", args: [], now: T0 + 2 * DAY, maxBytes: cap }, o);
        const left = yield* records<Result<QueryResult>>(o, "query", [
          "SELECT count(*), min(removed_at) FROM records_removed",
        ]);
        expect(left.ok && left.value.rows[0]).toEqual([n / 2, T0 + DAY + n / 2]);
      }),
  );

  it.effect(
    "keeps each call's CPU and wall time as the platform reported them, the true reason for a CPU stop, a run's wakes summed, and today's sum; null where the host does not measure",
    () =>
      Effect.gen(function* () {
        const o = "usage";
        const now = T0 + 3600_000;
        const ask = <A>(method: string, args: ReadonlyArray<unknown>, measuresUsage = true) =>
          post<A>("/records", { method, args, now, measuresUsage }, o);
        yield* ask("invocation", [
          invocation("tool-1", { startedAt: T0 + 1000, traceId: "t-tool" }),
        ]);
        yield* ask("invocation", [
          invocation("burn", {
            startedAt: T0 + 2000,
            traceId: "t-burn",
            outcome: "crashed",
            errorTag: "AppCrashed",
            errorMessage: "a guess",
          }),
        ]);
        yield* ask("invocation", [
          invocation("wake-1", {
            kind: "wake",
            name: "wake",
            startedAt: T0 + 3000,
            traceId: "t-wake",
          }),
        ]);
        yield* ask("ingest", [
          {
            spans: [],
            logs: [],
            runs: [
              { run: wf("w"), status: "running", time: T0 + 3000, traceId: "t-start" },
              { run: wf("w"), status: "completed", time: T0 + 3100 },
            ],
            steps: [
              {
                run: { workflow: "Digest", executionId: "w" },
                step: "gather",
                attempt: 1,
                status: "ok",
                replayed: false,
                error: null,
                startTime: T0 + 3000,
                durationMs: 20,
                traceId: "t-wake",
              },
            ],
          },
          { version: "v" },
        ]);
        expect(
          yield* ask("usage", [{ invocation: "tool-1", cpuMs: 12.4, wallMs: 30, outcome: "ok" }]),
        ).toBe(true);
        expect(
          yield* ask("usage", [{ invocation: "nowhere", cpuMs: 1, wallMs: 1, outcome: "ok" }]),
          "an event that matches no row changes nothing",
        ).toBe(false);
        yield* ask("usage", [
          {
            invocation: "burn",
            cpuMs: 32_000,
            wallMs: 34_195,
            outcome: "exceededCpu",
            message: "The app's code used more CPU time than one call may.",
            exception: "Durable Object exceeded its CPU time limit and was reset.",
          },
        ]);
        yield* ask("usage", [{ invocation: "wake-1", cpuMs: 7, wallMs: 9, outcome: "ok" }]);
        yield* ask("invocation", [
          invocation("tool-1", { startedAt: T0 + 1000, traceId: "t-tool", durationMs: 40 }),
        ]);
        const calls = yield* ask<
          ReadonlyArray<
            Invocation & { cpuMs: number | null; wallMs: number | null; measured: boolean }
          >
        >("calls", [{}]);
        const byId = Object.fromEntries(calls.map((call) => [call.id, call]));
        expect(byId["tool-1"], "a rewrite of the row keeps its figures").toMatchObject({
          cpuMs: 12,
          wallMs: 30,
          measured: true,
          durationMs: 40,
        });
        expect(byId["burn"], "the platform's reason replaces the guess").toMatchObject({
          outcome: "crashed",
          errorTag: "CpuLimitExceeded",
          errorMessage:
            "The app's code used more CPU time than one call may. The platform said: Durable Object exceeded its CPU time limit and was reset.",
          cpuMs: 32_000,
        });
        expect(byId["wake-1"]).toMatchObject({ cpuMs: 7, wallMs: 9 });
        const run = yield* ask<{ readonly usage: unknown }>("run", ["workflow:Digest:w"]);
        expect(run.usage, "a run shows the CPU of the wakes it ran in").toEqual({
          measured: true,
          cpuMs: 7,
          wallMs: 9,
          wakes: 1,
        });
        expect(
          (yield* ask<{ cpuMs: number }>("usageToday", [])).cpuMs,
          "the day's sum is the platform's reports, not the rows",
        ).toBe(0);
        yield* ask("countUsage", [T0 + 1000, 12, 30]);
        yield* ask("countUsage", [T0 + 2000, 32_000, 34_195]);
        yield* ask("countUsage", [T0 + 3000, 7, 9]);
        yield* ask("countUsage", [T0 + 4000, 1_200, 1_300]);
        expect(
          yield* ask("usageToday", []),
          "every report counts, a scheduled job's with no row as much as a call's",
        ).toEqual({
          day: "2026-11-27",
          measured: true,
          cpuMs: 33_219,
          wallMs: 35_534,
          calls: 4,
        });
        const unmeasured = yield* ask<ReadonlyArray<{ measured: boolean; cpuMs: number | null }>>(
          "calls",
          [{ limit: 1 }],
          false,
        );
        expect(unmeasured[0]?.measured, "a host that does not measure says so").toBe(false);
        expect((yield* ask<{ measured: boolean }>("usageToday", [], false)).measured).toBe(false);
      }),
  );

  for (const where of ["host", "facet"] as const) {
    it.effect(
      `runs SQL read-only and bounded, in the ${where === "host" ? "host's object" : "app's facet"}`,
      () =>
        Effect.gen(function* () {
          const path = where === "host" ? "/host-sql" : "/facet";
          const o = `sql-${where}`;
          const run = (
            sql: string,
            overrides: Record<string, unknown> = {},
            setup: ReadonlyArray<string> = [],
          ) => post<Result<QueryResult>>(path, { setup, query: query(sql, overrides) }, o);
          yield* run("SELECT 1", {}, [
            "CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT)",
            "DELETE FROM notes",
            "INSERT INTO notes (body) VALUES ('a'), ('b'), ('c')",
          ]);
          const count = Effect.map(
            run("SELECT count(*) AS n FROM notes"),
            (r: Result<QueryResult>) => (r.ok ? r.value.rows[0]?.[0] : r.error.message),
          );

          expect(yield* run("SELECT body FROM notes ORDER BY id")).toEqual({
            ok: true,
            value: {
              columns: ["body"],
              rows: [["a"], ["b"], ["c"]],
              truncated: false,
              rowsRead: 3,
            },
          });
          for (const write of [
            "INSERT INTO notes (body) VALUES ('evil')",
            "DELETE FROM notes RETURNING id",
            "UPDATE notes SET body = 'z'",
          ]) {
            const refused = yield* run(write);
            expect(refused).toMatchObject({ ok: false, error: { reason: "QueryRefused" } });
            expect(yield* count).toBe(3);
          }
          yield* run("DROP TABLE notes");
          expect(yield* count).toBe(3);
          expect(yield* run("SELECT 1; DELETE FROM notes")).toMatchObject({
            ok: false,
            error: { reason: "QueryRefused" },
          });
          expect(yield* run("SELECT ';' AS semi -- trailing comment;\n")).toMatchObject({
            ok: true,
            value: { rows: [[";"]] },
          });
          for (const refused of [
            "PRAGMA query_only = 1",
            "PRAGMA writable_schema = 1",
            "ATTACH DATABASE ':memory:' AS m",
            "COMMIT",
            "SAVEPOINT x",
          ]) {
            expect(yield* run(refused)).toMatchObject({
              ok: false,
              error: { reason: "QueryFailed" },
            });
          }
          expect(yield* run("SELECT body FROM notes", { maxRows: 2 })).toMatchObject({
            ok: true,
            value: { rows: [["a"], ["b"]], truncated: true },
          });
          expect(yield* run("SELECT body FROM notes", { maxBytes: 12 })).toMatchObject({
            ok: true,
            value: { rows: [["a"], ["b"]], truncated: true },
          });
          expect(yield* run("SELECT 'abcdef' AS v", { maxCellChars: 3 })).toMatchObject({
            ok: true,
            value: { rows: [["abc…"]] },
          });
          const endless = yield* run(
            "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT n FROM r",
            { maxRows: 1000 },
          );
          expect(endless).toMatchObject({ ok: true, value: { truncated: true } });
          expect(endless.ok && endless.value.rows.length).toBe(1000);
          expect(yield* run("SELECT nope FROM nowhere")).toMatchObject({
            ok: false,
            error: { reason: "QueryFailed" },
          });
          expect(yield* count).toBe(3);
        }),
    );
  }
});
