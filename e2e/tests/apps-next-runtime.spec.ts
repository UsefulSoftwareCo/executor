import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Context, Effect, Exit, Fiber, FileSystem, Layer, Schedule, Stream } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import {
  type AppDescription,
  type AppStatus,
  type HostReply,
  type Init,
  json,
  type McpReply,
  now,
  packageDir,
  request,
  serve,
  type Server,
  type StartFailure,
} from "../support/apps-next.ts";

class Notes extends Context.Service<Notes, Server>()("e2e/apps-next/Notes") {
  static readonly layer = Layer.effect(Notes, serve(`${packageDir}/example`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}
class Overlap extends Context.Service<Overlap, Server>()("e2e/apps-next/Overlap") {
  static readonly layer = Layer.effect(Overlap, serve(`${packageDir}/testing/overlap`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}
class OverlapIdle extends Context.Service<OverlapIdle, Server>()("e2e/apps-next/OverlapIdle") {
  static readonly layer = Layer.effect(OverlapIdle, serve(`${packageDir}/testing/overlap`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

const up = <I>(service: Context.Service<I, Server>) =>
  Effect.tap(Effect.service(service), (server) => server.ensureUp);

const rpcInit = (method: string, params: Record<string, unknown> = {}, user?: string): Init => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    "mcp-protocol-version": "2026-07-28",
    "mcp-method": method,
    ...(method === "tools/call" ? { "mcp-name": String(params["name"]) } : {}),
    ...(method === "resources/read" ? { "mcp-name": String(params["uri"]) } : {}),
    ...(user === undefined ? {} : { "x-test-user": user }),
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method,
    params: {
      ...params,
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
        "io.modelcontextprotocol/clientInfo": { name: "e2e", version: "1" },
      },
    },
  }),
});
const rpc = (origin: string, method: string, params: Record<string, unknown> = {}, user?: string) =>
  json(`${origin}/mcp`, rpcInit(method, params, user)) as Effect.Effect<
    McpReply,
    never,
    HttpClient.HttpClient
  >;
const defectOf = (header: string | undefined) =>
  header === undefined
    ? undefined
    : (JSON.parse(Buffer.from(header, "base64url").toString("utf8")) as unknown);
const callTool = (
  origin: string,
  name: string,
  args: unknown,
  user?: string,
  extra: Record<string, unknown> = {},
) => rpc(origin, "tools/call", { name, arguments: args, ...extra }, user);

interface HostState {
  readonly alarm: number | null;
  readonly inAlarm: boolean;
  readonly settingsReads: number;
  readonly setWakes: ReadonlyArray<{ readonly from: number; readonly to: number }>;
  readonly log: ReadonlyArray<{ event: string; detail: unknown; at: number }>;
  readonly telemetry: {
    readonly logs: ReadonlyArray<{ time: number; message: string }>;
    readonly spans: ReadonlyArray<string>;
  };
}
const hostState = (origin: string) =>
  json(`${origin}/__host/state`) as Effect.Effect<HostState, never, HttpClient.HttpClient>;
interface Run {
  readonly kind: string;
  readonly detail: string;
  readonly at: number;
}
const runs = (origin: string, user = "u1") =>
  json(`${origin}/runs`, { headers: { "x-test-user": user } }) as Effect.Effect<
    ReadonlyArray<Run>,
    never,
    HttpClient.HttpClient
  >;
const explainedOnFailure = <A, E, R>(
  origin: string,
  since: number,
  effect: Effect.Effect<A, E, R>,
) =>
  effect.pipe(
    Effect.onExit((exit) =>
      Exit.isSuccess(exit)
        ? Effect.void
        : Effect.gen(function* () {
            const state = yield* hostState(origin);
            const all = yield* runs(origin);
            yield* Effect.logError(
              "origin",
              origin,
              "host log",
              state.log
                .filter((entry) => entry.at >= since - 2_000)
                .map(
                  (entry) => `${entry.at - since} ${entry.event} ${JSON.stringify(entry.detail)}`,
                ),
              "runs",
              all
                .filter((run) => run.at >= since - 2_000)
                .map((run) => `${run.at - since} ${run.kind} ${run.detail}`),
              "telemetry",
              state.telemetry.logs
                .filter((log) => log.time >= since - 2_000)
                .map((log) => `${log.time - since} ${log.message}`),
            );
          }),
    ),
  );

const idleAfter = (origin: string, at: number) =>
  hostState(origin).pipe(
    Effect.map((state) => state.log.some((entry) => entry.event === "abort" && entry.at > at)),
    Effect.repeat({ schedule: Schedule.spaced("500 millis"), times: 180, until: (idle) => idle }),
    Effect.flatMap((idle) =>
      idle ? Effect.void : Effect.die(new Error(`the host did not let the app go after ${at}`)),
    ),
  );
const alarmCleared = (origin: string) =>
  hostState(origin).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("500 millis"),
      times: 120,
      until: (state) => state.alarm === null,
    }),
  );
const eventually = <A>(
  read: Effect.Effect<A, never, HttpClient.HttpClient>,
  done: (a: A) => boolean,
) => read.pipe(Effect.repeat({ schedule: Schedule.spaced("500 millis"), times: 120, until: done }));
const startReminders = (origin: string, prefix: string, count: number, seconds: number) =>
  Effect.forEach(
    Array.from({ length: count }, (_, i) => `${prefix}-${i}`),
    (id) =>
      Effect.tap(callTool(origin, "start_reminder", { id, seconds }, "u1"), (started) =>
        Effect.sync(() => expect(started.result.isError).toBe(false)),
      ),
    { discard: true },
  );
const reminders = (origin: string, prefix: string) =>
  Effect.map(runs(origin), (all) => all.filter((run) => run.detail.startsWith(`${prefix}-`)));

layer(Notes.layer, { excludeTestServices: true, timeout: "180 seconds" })(
  "the example app on workerd",
  (it) => {
    it.effect("bundles with its own Effect 4.1.6", () =>
      Effect.gen(function* () {
        const { bundle } = yield* up(Notes);
        expect(bundle.effectVersion).toBe("4.1.6");
        expect(bundle.bytes).toBeGreaterThan(0);
      }),
    );

    it.effect(
      "describes the app before any migration, from the bundle's entrypoint, without a database",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Notes);
          const { value } = (yield* json(`${origin}/__host/describe`)) as HostReply<AppDescription>;
          expect(value.contractVersion).toBe(1);
          expect(value.effectVersion).toBe("4.1.6");
          expect(value.unknownReason).toBeNull();
          expect(value.http).toEqual({ firstResponseMs: null });
          expect(value.hooks).toEqual({ onLink: 0, onUnlink: 0 });
          expect(value.mcp).toEqual({
            path: "/mcp",
            name: "notes",
            version: "1.0.0",
            instructions:
              "Notes for each member. Use add_note and list_notes; start_reminder waits durably.",
          });
          expect(value.scheduledJobs).toHaveLength(1);
          expect(value.scheduledJobs[0]).toMatchObject({
            name: "tick",
            cron: "0,10,20,30,40,50 * * * * *",
            timeZone: "UTC",
            calculateNextRunFromPrevious: false,
            skipIfOlderThanMs: 86_400_000,
          });
          expect(value.accounts).toEqual([
            {
              name: "github",
              owner: "user",
              provider: {
                name: "GitHub",
                auth: {
                  oauth: {
                    type: "oauth2",
                    authorizationUrl: "https://github.com/login/oauth/authorize",
                    tokenUrl: "https://github.com/login/oauth/access_token",
                    scopes: ["read:user"],
                    response: {
                      type: "object",
                      properties: { access_token: { type: "string" } },
                      required: ["access_token"],
                    },
                  },
                },
                hosts: ["api.github.com"],
              },
            },
            {
              name: "slack",
              owner: "app",
              provider: {
                name: "Slack",
                auth: {
                  key: {
                    type: "secrets",
                    label: "Bot token",
                    fields: {
                      type: "object",
                      properties: { api_key: { type: "string", title: "Bot token" } },
                      required: ["api_key"],
                    },
                  },
                },
                hosts: ["slack.com"],
              },
            },
            {
              name: "openai",
              owner: "app",
              provider: {
                name: "OpenAI",
                auth: {
                  apiKey: {
                    type: "secrets",
                    label: "API key",
                    fields: {
                      type: "object",
                      properties: { token: { type: "string", minLength: 1 } },
                      required: ["token"],
                      additionalProperties: true,
                      $defs: {},
                      $schema: "https://json-schema.org/draft/2020-12/schema",
                    },
                  },
                  adminKey: {
                    type: "secrets",
                    label: "Admin API key",
                    fields: {
                      type: "object",
                      properties: { token: { type: "string", minLength: 1 } },
                      required: ["token"],
                      additionalProperties: true,
                      $defs: {},
                      $schema: "https://json-schema.org/draft/2020-12/schema",
                    },
                  },
                },
                hosts: ["api.openai.com"],
                checked: true,
              },
            },
          ]);
        }),
    );

    it.effect("applies the migrations once", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(Notes);
        const first = (yield* json(`${origin}/__host/migrate`)) as {
          value: { applied: Array<unknown> };
        };
        expect(first.value.applied).toEqual([
          [1, "create_notes"],
          [2, "create_runs"],
          [3, "runs_member"],
        ]);
        const again = (yield* json(`${origin}/__host/migrate`)) as {
          value: { applied: Array<unknown> };
        };
        expect(again.value.applied).toEqual([]);
      }),
    );

    it.effect(
      "serves its request-scoped MCP server: discover, tools/list with a cache hint, tools/call",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Notes);
          const discover = yield* rpc(origin, "server/discover");
          expect(discover.result.supportedVersions).toEqual(["2026-07-28"]);
          expect(discover.result.instructions).toContain("Notes for each member");
          expect(discover.result.capabilities.tools).toEqual({ listChanged: false });
          const list = yield* rpc(origin, "tools/list");
          expect(list.result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual([
            "add_note",
            "clear_notes",
            "list_notes",
            "queue_summary",
            "start_reminder",
            "summarize",
            "whoami",
          ]);
          expect(list.result.ttlMs).toBe(3_600_000);
          expect(list.result.cacheScope).toBe("private");
          const added = yield* callTool(origin, "add_note", { text: "hello" }, "u1");
          expect(added.result.structuredContent).toMatchObject({ text: "hello" });
          const listed = yield* callTool(origin, "list_notes", {}, "u1");
          expect(
            (listed.result.structuredContent as ReadonlyArray<{ text: string }>).map(
              (note) => note.text,
            ),
          ).toEqual(["hello"]);
          expect(
            (yield* callTool(origin, "list_notes", {}, "u2")).result.structuredContent,
          ).toEqual([]);
          const initialize = yield* request(`${origin}/mcp`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "initialize",
              params: {
                protocolVersion: "2025-11-25",
                capabilities: {},
                clientInfo: { name: "e2e", version: "1" },
              },
            }),
          });
          const refused = yield* Effect.orDie(initialize.text);
          expect(refused).not.toContain('"serverInfo"');
        }),
    );

    it.effect(
      "asks from a Toolkit handler with Ask, and the question survives the app being stopped",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Notes);
          yield* callTool(origin, "add_note", { text: "to clear" }, "u3");
          const asked = yield* callTool(origin, "clear_notes", {}, "u3");
          expect(asked.result.resultType).toBe("input_required");
          expect(asked.result.inputRequests.q0.method).toBe("elicitation/create");
          expect(asked.result.inputRequests.q0.params.message).toBe("Delete all your notes?");
          const requestState = asked.result.requestState as string;
          expect(
            (yield* callTool(origin, "list_notes", {}, "u3")).result.structuredContent,
          ).toHaveLength(1);
          yield* request(`${origin}/__host/evict`);
          const declined = yield* callTool(origin, "clear_notes", {}, "u3", {
            requestState,
            inputResponses: { q0: { action: "decline" } },
          });
          expect(declined.result.structuredContent).toBe("Kept your notes");
          yield* request(`${origin}/__host/evict`);
          const accepted = yield* callTool(origin, "clear_notes", {}, "u3", {
            requestState,
            inputResponses: { q0: { action: "accept", content: { confirm: true } } },
          });
          expect(accepted.result.resultType).toBe("complete");
          expect(accepted.result.structuredContent).toBe("Deleted 1 notes");
          expect(
            (yield* callTool(origin, "list_notes", {}, "u3")).result.structuredContent,
          ).toEqual([]);
          const forged = yield* callTool(origin, "clear_notes", {}, "u3", {
            requestState: "forged.signature",
            inputResponses: { q0: { action: "accept", content: { confirm: true } } },
          });
          expect(forged.error.message).toBe("requestState failed verification");
        }),
    );

    it.effect(
      "a question's state answers only the member it was asked of, and an answer counts only for a question the state says was asked",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Notes);
          yield* callTool(origin, "add_note", { text: "u4's" }, "u4");
          yield* callTool(origin, "add_note", { text: "u5's" }, "u5");
          const asked = yield* callTool(origin, "clear_notes", {}, "u4");
          expect(asked.result.resultType).toBe("input_required");
          const requestState = asked.result.requestState as string;
          const replayed = yield* callTool(origin, "clear_notes", {}, "u5", {
            requestState,
            inputResponses: { q0: { action: "accept", content: { confirm: true } } },
          });
          expect(replayed.error.message).toBe("requestState belongs to another request");
          const unasked = yield* callTool(origin, "clear_notes", {}, "u5", {
            inputResponses: { q0: { action: "accept", content: { confirm: true } } },
          });
          expect(unasked.result.resultType).toBe("input_required");
          expect(
            (yield* callTool(origin, "list_notes", {}, "u5")).result.structuredContent,
          ).toHaveLength(1);
          const answered = yield* callTool(origin, "clear_notes", {}, "u4", {
            requestState,
            inputResponses: { q0: { action: "accept", content: { confirm: true } } },
          });
          expect(answered.result.structuredContent).toBe("Deleted 1 notes");
        }),
    );

    it.effect("shows each member only their own runs, beside the ones that are nobody's", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(Notes);
        yield* startReminders(origin, "own", 1, 0);
        yield* eventually(reminders(origin, "own"), (rows) =>
          rows.some((row) => row.kind === "reminder-finished"),
        );
        const theirs = (yield* runs(origin, "u2")).filter((run) => run.detail.startsWith("own-"));
        expect(theirs, "another member sees none of u1's reminder").toEqual([]);
        const outsider = yield* request(`${origin}/runs`);
        expect(outsider.status).toBe(401);
      }),
    );

    it.effect("lists the skill and serves its file", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(Notes);
        const skills = yield* rpc(origin, "skills/list");
        expect(skills.result.skills).toHaveLength(1);
        expect(skills.result.skills[0]?.uri).toBe("skill://notes/SKILL.md");
        expect(skills.result.skills[0]?.frontmatter.name).toBe("notes");
        const read = yield* rpc(origin, "resources/read", { uri: "skill://notes/SKILL.md" });
        expect(read.result.contents[0]?.text).toContain("# Notes");
      }),
    );

    it.effect(
      "gives Session.current the identity header's caller, in a tool call and a route",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Notes);
          const who = yield* callTool(origin, "whoami", {}, "u1");
          expect(who.result.structuredContent).toEqual({ userId: "u1", organizationId: "local" });
          const me = yield* json(`${origin}/me`, { headers: { "x-test-user": "u2" } });
          expect(me).toEqual({
            user: { id: "u2", name: "User u2" },
            organization: { id: "local" },
          });
        }),
    );

    it.effect(
      "fails Session.current with NoSession when nobody is signed in, and ignores a forged header",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Notes);
          const anonymous = yield* callTool(origin, "whoami", {});
          expect(anonymous.result.isError).toBe(true);
          expect(anonymous.result.content[0]?.text).toBe("Nobody is signed in");
          const route = yield* request(`${origin}/me`, {
            headers: {
              "x-executor-identity": JSON.stringify({
                user: { id: "forged" },
                organization: { id: "x" },
              }),
            },
          });
          expect(route.status).toBe(401);
          expect(yield* Effect.orDie(route.json)).toEqual({
            _tag: "NoSession",
            message: "Nobody is signed in",
          });
        }),
    );

    it.effect("streams a route's response as it is produced", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(Notes);
        const response = yield* request(`${origin}/stream`);
        const arrivals: Array<{ at: number; text: string }> = [];
        const decoder = new TextDecoder();
        yield* Stream.runForEach(response.stream, (chunk) =>
          Effect.map(now, (at) => void arrivals.push({ at, text: decoder.decode(chunk) })),
        ).pipe(Effect.orDie);
        const lines = arrivals
          .map((a) => a.text)
          .join("")
          .split("\n")
          .filter(Boolean);
        expect(lines.map((line) => line.split(" ").slice(0, 2).join(" "))).toEqual([
          "chunk 1",
          "chunk 2",
          "chunk 3",
        ]);
        expect(arrivals.length).toBeGreaterThanOrEqual(3);
        expect(arrivals.at(-1)!.at - arrivals[0]!.at).toBeGreaterThanOrEqual(500);
      }),
    );

    it.effect("lets an outsider reach the paths the app declares public, and nothing else", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(Notes);
        const { value } = (yield* json(`${origin}/__host/describe`)) as HostReply<AppDescription>;
        expect(value.publicPaths).toEqual(["/webhooks/ping"]);
        const outsider = { "x-test-outsider": "1" };
        const posted = yield* request(`${origin}/webhooks/ping`, {
          method: "POST",
          headers: outsider,
          body: "hello hook",
        });
        expect(posted.status).toBe(200);
        expect(yield* Effect.orDie(posted.text)).toBe("received");
        expect(
          (yield* runs(origin)).filter((run) => run.kind === "webhook").map((run) => run.detail),
        ).toEqual(["hello hook"]);
        for (const path of ["/runs", "/me", "/stream", "/mcp", "/webhooks/other"]) {
          expect((yield* request(`${origin}${path}`, { headers: outsider })).status).toBe(401);
        }
      }),
    );

    it.effect(
      "is let go by the host when idle, and the scheduled job fires from the alarm after",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Notes);
          yield* json(`${origin}/__host/migrate`);
          yield* json(`${origin}/__host/wake`);
          const since = yield* now;
          return yield* explainedOnFailure(
            origin,
            since,
            Effect.gen(function* () {
              const after = (log: HostState["log"], event: string, at: number) =>
                log.find((entry) => entry.event === event && entry.at > at);
              const cycle = (log: HostState["log"]) => {
                const abort = after(log, "abort", since);
                const alarm = abort && after(log, "alarm", abort.at);
                const start = alarm && after(log, "start", abort.at);
                const again = start && after(log, "abort", start.at);
                return abort && alarm && start && again && alarm.at <= start.at
                  ? { abort, alarm, start, again }
                  : undefined;
              };
              const seen = yield* hostState(origin).pipe(
                Effect.map((state) => cycle(state.log)),
                Effect.repeat({
                  schedule: Schedule.spaced("1 second"),
                  times: 90,
                  until: (found) => found !== undefined,
                }),
              );
              expect(seen).toBeDefined();
              const { abort, alarm, start, again } = seen!;
              const ticks = (yield* runs(origin)).filter(
                (run) => run.kind === "tick" && run.at > since,
              );
              const fromAlarm = ticks.find((tick) => tick.at >= start.at && tick.at <= again.at);
              expect(fromAlarm).toBeDefined();
              expect(abort.at).toBeLessThan(alarm.at);
              expect(fromAlarm!.at - Date.parse(fromAlarm!.detail)).toBeLessThan(5_000);
              // external: the host reads the app's status in the wake's own answer, so a wake asks for no second alarm at once.
              const state0 = yield* hostState(origin);
              const immediate = state0.log.filter(
                (entry) =>
                  entry.event === "set-wake" &&
                  entry.at >= abort.at &&
                  typeof entry.detail === "number" &&
                  entry.detail <= entry.at + 100,
              );
              expect(immediate).toEqual([]);
              const state = yield* hostState(origin);
              const aborts = state.log.filter(
                (entry) => entry.event === "abort" && entry.at > since,
              );
              for (const [tick, next] of ticks
                .slice(0, -1)
                .map((t, i) => [t, ticks[i + 1]!] as const)) {
                expect(aborts.some((a) => a.at > tick.at && a.at < next.at)).toBe(true);
              }
              // external: workerd's getAlarm() reads null while the alarm handler runs, so look again.
              const armed = yield* hostState(origin).pipe(
                Effect.map((later) => later.alarm),
                Effect.repeat({
                  schedule: Schedule.spaced("300 millis"),
                  times: 5,
                  until: (alarm) => alarm !== null,
                }),
              );
              expect(armed).not.toBeNull();
              expect(armed!).toBeGreaterThan(ticks.at(-1)!.at);
            }),
          );
        }),
    );

    it.effect("says so when telling the host its next wake fails, and tells it again", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(Notes);
        const since = yield* now;
        yield* json(`${origin}/__host/fail-set-wake?times=1`);
        yield* startReminders(origin, "told-again", 1, 6);
        const state = yield* eventually(hostState(origin), (look) => {
          const failed = look.log.find(
            (entry) => entry.event === "set-wake-failed" && entry.at > since,
          );
          return (
            failed !== undefined &&
            look.log.some((entry) => entry.event === "set-wake" && entry.at > failed.at) &&
            look.telemetry.logs.some((line) => line.message.includes("apps: setWake failed"))
          );
        });
        expect(
          state.telemetry.logs.some((line) => line.message.includes("apps: setWake failed")),
        ).toBe(true);
      }),
    );

    it.effect("resumes sleeping workflows after the facet is aborted mid-sleep", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(Notes);
        const since = yield* now;
        return yield* explainedOnFailure(
          origin,
          since,
          Effect.gen(function* () {
            yield* startReminders(origin, "evicted", 3, 4);
            yield* Effect.sleep("1 second");
            expect(yield* json(`${origin}/reminder/evicted-0`)).toEqual({ state: "suspended" });
            yield* request(`${origin}/__host/evict`);
            const evictedAt = yield* now;
            yield* idleAfter(origin, evictedAt + 3_000);
            const mine = yield* reminders(origin, "evicted");
            const finished = mine.filter((run) => run.kind === "reminder-finished");
            expect(finished).toHaveLength(3);
            for (const run of finished) {
              const began = mine.find(
                (other) => other.kind === "reminder-started" && other.detail === run.detail,
              )!;
              expect(run.at).toBeGreaterThan(evictedAt);
              expect(run.at - began.at).toBeGreaterThanOrEqual(4_000);
              // external: an alarm resumes it; with none, Effect's own storage poll would, ten minutes on.
              expect(run.at).toBeLessThan(evictedAt + 60_000);
            }
          }),
        );
      }),
    );

    it.effect(
      "resumes workflows when the facet is aborted at once, while they are still starting",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Notes);
          const since = yield* now;
          return yield* explainedOnFailure(
            origin,
            since,
            Effect.gen(function* () {
              for (const round of [0, 1, 2]) {
                yield* startReminders(origin, `cut${round}`, 10, 2);
                yield* request(`${origin}/__host/evict`);
                yield* idleAfter(origin, (yield* now) + 2_000);
                const mine = yield* reminders(origin, `cut${round}`);
                // external: Effect runs an activity at least once: one cut after it ran but before its reply was stored runs again.
                const ids = (kind: string) =>
                  new Set(mine.filter((run) => run.kind === kind).map((run) => run.detail));
                expect(ids("reminder-started").size).toBe(10);
                expect(ids("reminder-finished").size).toBe(10);
                expect(mine.filter((run) => run.kind === "reminder-finished")).toHaveLength(10);
              }
            }),
          );
        }),
    );

    it.effect("resumes sleeping workflows after workerd is killed and restarted", () =>
      Effect.gen(function* () {
        const notes = yield* up(Notes);
        const since = yield* now;
        return yield* explainedOnFailure(
          notes.origin,
          since,
          Effect.gen(function* () {
            yield* startReminders(notes.origin, "restarted", 5, 8);
            const startedAt = yield* now;
            yield* Effect.sleep("2 seconds");
            yield* notes.killAndRestart(3_000);
            const restartedAt = yield* now;
            yield* idleAfter(notes.origin, startedAt + 8_000);
            const readAt = yield* now;
            const mine = yield* reminders(notes.origin, "restarted");
            const finished = mine.filter((run) => run.kind === "reminder-finished");
            expect(finished).toHaveLength(5);
            for (const run of finished) {
              const began = mine.find(
                (other) => other.kind === "reminder-started" && other.detail === run.detail,
              )!;
              expect(run.at).toBeGreaterThan(restartedAt);
              expect(run.at).toBeLessThan(readAt);
              expect(run.at - began.at).toBeGreaterThanOrEqual(8_000);
              // external: an alarm resumes it; with none, Effect's own storage poll would, ten minutes on.
              expect(run.at - began.at).toBeLessThan(60_000);
              expect(began.at).toBeGreaterThanOrEqual(startedAt - 1_000);
            }
          }),
        );
      }),
    );

    it.effect(
      "streams for more than a minute and several megabytes through the host into the facet",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Notes);
          const seconds = 70;
          const kib = 96;
          const started = yield* now;
          const response = yield* request(`${origin}/long?seconds=${seconds}&kib=${kib}`);
          expect(response.status).toBe(200);
          let bytes = 0;
          yield* Stream.runForEach(response.stream, (chunk) =>
            Effect.sync(() => void (bytes += chunk.length)),
          ).pipe(Effect.orDie);
          expect(bytes).toBe(seconds * kib * 1024);
          expect((yield* now) - started).toBeGreaterThanOrEqual((seconds - 1) * 1_000);
          const state = yield* hostState(origin);
          const end = yield* now;
          expect(
            state.log.filter(
              (entry) =>
                entry.event === "abort" && entry.at > started + 3_000 && entry.at < end - 3_000,
            ),
          ).toEqual([]);
        }),
      120_000,
    );
  },
);

class NeedsSetup extends Context.Service<NeedsSetup, Server>()("e2e/apps-next/NeedsSetup") {
  static readonly layer = Layer.effect(NeedsSetup, serve(`${packageDir}/testing/needs-setup`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

layer(NeedsSetup.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "an app that cannot start until a secret is set",
  (it) => {
    it.effect(
      "says why on every way in, goes idle without retrying, and starts once the secret is set",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(NeedsSetup);
          const { value: description } = (yield* json(
            `${origin}/__host/describe`,
          )) as HostReply<AppDescription>;
          expect(description.mcp).toBe("unknown");
          expect(description.startFailure).toMatchObject({
            reason: "missing-setting",
            settings: ["STRIPE_SECRET"],
          });
          expect(
            (yield* json(`${origin}/__host/migrate`)) as HostReply<{
              applied: ReadonlyArray<unknown>;
            }>,
          ).toMatchObject({ value: { applied: [] } });
          for (const path of ["/hello", "/mcp"]) {
            const refused = yield* request(
              `${origin}${path}`,
              path === "/mcp"
                ? { method: "POST", body: "{}", headers: { "x-test-user": "u1" } }
                : { headers: { "x-test-user": "u1" } },
            );
            expect(refused.status).toBe(503);
            expect(refused.headers["x-executor-start-failure"]).toBe("missing-setting");
            const body = (yield* Effect.orDie(refused.json)) as unknown as {
              error: string;
              failure: StartFailure;
              hint: string;
            };
            expect(body.error).toBe("app_not_started");
            expect(body.failure).toMatchObject({
              reason: "missing-setting",
              settings: ["STRIPE_SECRET"],
            });
            expect(body.hint).toBe("Set STRIPE_SECRET in the app's settings, then call again.");
          }
          const anonymous = yield* request(`${origin}/hello`);
          expect(anonymous.status).toBe(503);
          expect(anonymous.headers["x-executor-start-failure"]).toBe("missing-setting");
          expect(
            JSON.stringify(yield* Effect.orDie(anonymous.json)),
            "a caller who is not a member is told nothing of the app's settings",
          ).not.toContain("STRIPE_SECRET");
          for (const method of ["status", "wake"]) {
            const { value: answer } = (yield* json(`${origin}/__host/${method}`)) as HostReply<
              AppStatus | { readonly status: AppStatus }
            >;
            const value = "status" in answer ? answer.status : answer;
            expect(value).toMatchObject({ inFlight: false, next: null, reasons: ["needs-setup"] });
            expect(value.failure).toMatchObject({
              reason: "missing-setting",
              settings: ["STRIPE_SECRET"],
            });
          }
          yield* json(`${origin}/__host/evict`);
          const { value: reloaded } = (yield* json(
            `${origin}/__host/status`,
          )) as HostReply<AppStatus>;
          expect(reloaded).toMatchObject({ inFlight: false, next: null, reasons: ["needs-setup"] });
          expect(reloaded.failure).toMatchObject({
            reason: "missing-setting",
            settings: ["STRIPE_SECRET"],
          });
          const before = yield* alarmCleared(origin);
          expect(before.alarm).toBeNull();
          yield* Effect.sleep("4 seconds");
          const after = yield* hostState(origin);
          expect(after.log.filter((entry) => entry.event === "alarm").length).toBe(
            before.log.filter((entry) => entry.event === "alarm").length,
          );
          yield* request(`${origin}/__host/settings`, {
            method: "POST",
            body: JSON.stringify({ STRIPE_SECRET: "sk_test_123" }),
          });
          const ready = yield* request(`${origin}/hello`);
          expect(ready.status).toBe(200);
          expect(yield* Effect.orDie(ready.text)).toBe("ready, secret of 11 characters");
          const { value: started } = (yield* json(
            `${origin}/__host/status`,
          )) as HostReply<AppStatus>;
          expect(started.failure).toBeNull();
        }),
    );
  },
);

class Rollback extends Context.Service<Rollback, Server>()("e2e/apps-next/Rollback") {
  static readonly layer = Layer.effect(Rollback, serve(`${packageDir}/testing/rollback/v1`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

layer(Rollback.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "runs for code a version no longer has",
  (it) => {
    it.effect("are parked while it is gone, keep the app idle, and resume when it comes back", () =>
      Effect.gen(function* () {
        const app = yield* up(Rollback);
        const deploy = Effect.andThen(
          json(`${app.origin}/__host/migrate`),
          json(`${app.origin}/__host/wake`),
        );
        yield* deploy;
        expect(yield* Effect.orDie((yield* request(`${app.origin}/start/w1`)).text)).toBe(
          "started",
        );
        yield* Effect.sleep("2 seconds");
        yield* app.redeployOverSameStorage(`${packageDir}/testing/rollback/v2`);
        yield* deploy;
        yield* Effect.sleep("4 seconds");
        const { value: parked } = (yield* json(
          `${app.origin}/__host/status`,
        )) as HostReply<AppStatus>;
        expect(parked).toMatchObject({ inFlight: false, next: null });
        expect(parked.parked).toEqual([
          { kind: "scheduled-job", name: "legacy-job", runs: 1 },
          { kind: "workflow", name: "Legacy", runs: 1 },
        ]);
        const listed = (
          (yield* json(`${app.origin}/__host/state`)) as {
            telemetry: {
              runs: ReadonlyArray<{
                run: { kind: string; workflow?: string; executionId?: string; job?: string };
                status: string;
                error?: { tag: string | null; detail: unknown } | null;
              }>;
            };
          }
        ).telemetry.runs.filter((update) => update.status === "parked");
        expect(listed.map((update) => update.error?.detail)).toEqual(
          expect.arrayContaining([
            { waitingFor: { workflow: "Legacy" } },
            { waitingFor: { job: "legacy-job" } },
          ]),
        );
        const quiet = yield* alarmCleared(app.origin);
        expect(quiet.alarm).toBeNull();
        yield* Effect.sleep("6 seconds");
        const later = yield* hostState(app.origin);
        expect(later.alarm).toBeNull();
        expect(later.log.filter((entry) => entry.event === "alarm").length).toBe(
          quiet.log.filter((entry) => entry.event === "alarm").length,
        );
        yield* app.redeployOverSameStorage(`${packageDir}/testing/rollback/v1`);
        yield* deploy;
        const all = (yield* eventually(
          json(`${app.origin}/runs`) as Effect.Effect<
            ReadonlyArray<{ kind: string; detail: string }>,
            never,
            HttpClient.HttpClient
          >,
          (rows) =>
            rows.some((run) => run.kind === "legacy-ended") &&
            rows.filter((run) => run.kind === "legacy-job").length >= 2,
        )) as ReadonlyArray<{ kind: string; detail: string }>;
        expect(all.filter((run) => run.kind === "legacy-began").map((run) => run.detail)).toEqual([
          "w1",
        ]);
        expect(all.filter((run) => run.kind === "legacy-ended").map((run) => run.detail)).toEqual([
          "w1",
        ]);
        expect(all.filter((run) => run.kind === "legacy-job").length).toBeGreaterThanOrEqual(2);
        const { value: back } = (yield* json(
          `${app.origin}/__host/status`,
        )) as HostReply<AppStatus>;
        expect(back.parked).toEqual([]);
      }),
    );
  },
);

class Files extends Context.Service<Files, Server>()("e2e/apps-next/Files") {
  static readonly layer = Layer.effect(Files, serve(`${packageDir}/test-apps/files`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

layer(Files.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "an app's files on workerd",
  (it) => {
    it.effect(
      "an app with nothing due tells the host nothing while a call is in it, and says it settled once after",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Files);
          yield* json(`${origin}/__host/evict`);
          const before = (yield* hostState(origin)).log.length;
          const answer = yield* callTool(origin, "write_then_wait", {}, "u1");
          const answeredAt = Date.now();
          expect(answer.result.isError, JSON.stringify(answer)).toBe(false);
          yield* Effect.sleep("1 second");
          const wakes = (yield* hostState(origin)).log
            .slice(before)
            .filter((entry) => entry.event === "set-wake");
          expect(wakes.length, JSON.stringify(wakes)).toBeLessThanOrEqual(1);
          for (const wake of wakes)
            expect(wake.at, "no wake is set while the call is in the app").toBeGreaterThanOrEqual(
              answeredAt - 50,
            );
        }),
    );
    it.effect(
      "a start that asks for no setting doesn't read the settings, and a call that asks twice reads them once",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Files);
          yield* json(`${origin}/__host/evict`);
          const before = (yield* hostState(origin)).settingsReads;
          const planted = yield* callTool(origin, "plant", { secret: "s" }, "u1");
          expect(planted.result.isError, JSON.stringify(planted)).toBe(false);
          expect((yield* hostState(origin)).settingsReads).toBe(before);
          const greeted = yield* callTool(origin, "greet", {}, "u1");
          expect(greeted.result.isError, JSON.stringify(greeted)).toBe(false);
          expect(greeted.result.structuredContent).toEqual({
            first: "hello from settings",
            second: "hello from settings",
          });
          expect((yield* hostState(origin)).settingsReads).toBe(before + 1);
        }),
    );
    it.effect(
      "a defect reaches the host as a header, the caller's answer stays generic, and a declared failure sends none",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Files);
          const broke = yield* request(
            `${origin}/mcp`,
            rpcInit("tools/call", { name: "break", arguments: {} }, "u1"),
          );
          const defect = defectOf(broke.headers["x-executor-app-defect"]);
          expect(defect).toMatchObject({ name: "Error", message: "no such column: name" });
          expect((defect as { place: unknown }).place).toEqual(expect.stringMatching(/:\d+:\d+$/u));
          expect(JSON.stringify(yield* Effect.orDie(broke.json))).toContain(
            "Tool execution failed due to an internal server error.",
          );
          const refused = yield* request(
            `${origin}/mcp`,
            rpcInit("tools/call", { name: "refuse", arguments: {} }, "u1"),
          );
          expect(refused.headers["x-executor-app-defect"]).toBeUndefined();
          const route = yield* request(`${origin}/broken`);
          expect(route.status).toBe(500);
          expect(defectOf(route.headers["x-executor-app-defect"])).toMatchObject({
            name: "Error",
            message: "the route broke",
          });
          const fine = yield* request(
            `${origin}/mcp`,
            rpcInit("tools/call", { name: "greet", arguments: {} }, "u1"),
          );
          expect(fine.headers["x-executor-app-defect"]).toBeUndefined();
        }),
    );
    it.effect(
      "a call still being answered is counted in the copy's own status, so a host instance that did not open it sees it",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Files);
          const settled = () =>
            Effect.map(
              json(`${origin}/__host/settle`) as Effect.Effect<
                HostReply<{ status: AppStatus }>,
                never,
                HttpClient.HttpClient
              >,
              (reply) => reply.value.status,
            );
          expect((yield* settled()).openCalls).toBe(0);
          const call = yield* Effect.forkChild(callTool(origin, "write_then_wait", {}, "u1"));
          yield* Effect.sleep("500 millis");
          const during = yield* settled();
          expect(during.openCalls, "the call is open in the copy").toBe(1);
          expect(during.askAgainAt, "and the host is asked to look again").not.toBeNull();
          const answer = yield* Fiber.join(call);
          expect(answer.result.isError, JSON.stringify(answer)).toBe(false);
          const after = yield* settled();
          expect(after.openCalls, "and no longer once its answer has been sent").toBe(0);
        }),
    );
    it.effect(
      "a call that stops on a setting with no value gets the same needs-setup answer as a start, naming nothing to a caller who is not a member",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Files);
          const asMember = yield* request(`${origin}/secret`, { headers: { "x-test-user": "u1" } });
          expect(asMember.status).toBe(503);
          expect(asMember.headers["x-executor-start-failure"]).toBe("missing-setting");
          const named = (yield* Effect.orDie(asMember.json)) as {
            error: string;
            failure: { settings: ReadonlyArray<string>; message: string };
            hint: string;
          };
          expect(named.error).toBe("app_not_started");
          expect(named.failure.settings).toEqual(["WEBHOOK_SECRET"]);
          expect(named.failure.message).toContain("settings page");
          const tool = yield* request(
            `${origin}/mcp`,
            rpcInit("tools/call", { name: "signed", arguments: {} }, "u1"),
          );
          expect(tool.status, "a tool call gets it too").toBe(503);
          expect(tool.headers["x-executor-start-failure"]).toBe("missing-setting");
          const outsider = yield* request(`${origin}/hook`, { method: "POST", body: "{}" });
          expect(outsider.status).toBe(503);
          const unnamed = (yield* Effect.orDie(outsider.json)) as {
            failure: { settings: ReadonlyArray<string>; message: string };
          };
          expect(unnamed.failure).toMatchObject({
            settings: [],
            message: "The app is not set up yet.",
          });
          expect(JSON.stringify(unnamed)).not.toContain("WEBHOOK_SECRET");
        }),
    );
    it.effect(
      "one writeFile and one readFile of 40 MiB pass, past workerd's 32 MiB limit on one RPC value",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Files);
          const answer = yield* callTool(origin, "big", { mib: 40 }, "u1");
          expect(answer.result.isError, JSON.stringify(answer)).toBe(false);
          expect(answer.result.structuredContent).toEqual({ size: 40 * 1024 * 1024, ok: true });
        }),
    );
  },
);

class Background extends Context.Service<Background, Server>()("e2e/apps-next/Background") {
  static readonly layer = Layer.effect(
    Background,
    serve(`${packageDir}/test-apps/background`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

layer(Background.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "an app that computes, on workerd",
  (it) => {
    it.effect(
      "a tool that computes from its first line starts with no call to the host outstanding",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Background);
          yield* json(`${origin}/__host/migrate`);
          yield* json(`${origin}/__host/slow-set-wake?ms=800`);
          const before = (yield* hostState(origin)).setWakes.length;
          const started = yield* callTool(origin, "start_nap", { id: "quiet", seconds: 30 }, "u1");
          expect(started.result.isError, JSON.stringify(started)).toBe(false);
          yield* Effect.sleep("60 millis");
          const answer = yield* callTool(origin, "burn_from_start", { rounds: 20_000_000 }, "u1");
          yield* json(`${origin}/__host/slow-set-wake?ms=0`);
          expect(answer.result.isError, JSON.stringify(answer)).toBe(false);
          const { startedAt } = answer.result.structuredContent as { startedAt: number };
          yield* Effect.sleep("1 second");
          const sent = (yield* hostState(origin)).setWakes.slice(before);
          expect(sent.length, "starting a run told the host its next wake").toBeGreaterThan(0);
          for (const span of sent)
            expect(
              span.to <= startedAt || span.from >= startedAt,
              `a setWake (${JSON.stringify(span)}) was outstanding when the tool began at ${startedAt}`,
            ).toBe(true);
        }),
    );
    it.effect(
      "a run that slept briefly and now sleeps longer reports its real wake, not the replayed sleep that is over",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Background);
          yield* json(`${origin}/__host/migrate`);
          const started = yield* callTool(origin, "start_two_sleeps", { id: "wake-at" }, "u1");
          expect(started.result.isError, JSON.stringify(started)).toBe(false);
          const since = Date.now();
          const sleeps = (state: unknown) =>
            (
              state as {
                telemetry: {
                  runs: ReadonlyArray<{
                    run: { kind: string; workflow?: string };
                    status: string;
                    time: number;
                    wakeAt?: number | null;
                  }>;
                };
              }
            ).telemetry.runs.filter(
              (update) =>
                update.run.kind === "workflow" &&
                update.run.workflow === "TwoSleeps" &&
                update.status === "sleeping" &&
                typeof update.wakeAt === "number",
            );
          const state = yield* eventually(json(`${origin}/__host/state`), (state) =>
            sleeps(state).some((update) => update.time > since + 1_000),
          );
          const later = sleeps(state).filter((update) => update.time > since + 1_000);
          expect(later.length, "the run slept again after its short sleep").toBeGreaterThan(0);
          for (const update of later)
            expect(
              update.wakeAt! - update.time,
              "after the 1 s sleep is over, the run wakes for its 30 s one",
            ).toBeGreaterThan(20_000);
        }),
    );
    it.effect(
      "an activity whose copy is taken away while it runs is run again, and the run completes",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Background);
          yield* json(`${origin}/__host/migrate`);
          type Event = { readonly kind: string; readonly detail: string; readonly at: number };
          const events = Effect.map(callTool(origin, "events", {}, "u1"), (answer) => {
            const content = answer.result.structuredContent as unknown;
            const all = (
              Array.isArray(content) ? content : (content as { result?: unknown })?.result
            ) as ReadonlyArray<Event> | undefined;
            if (all === undefined) throw new Error(`events answered ${JSON.stringify(answer)}`);
            return all.filter((event) => event.detail === "cut");
          });
          const started = yield* callTool(origin, "start_slow_step", { id: "cut" }, "u1");
          expect(started.result.isError, JSON.stringify(started)).toBe(false);
          yield* eventually(events, (all) => all.some((event) => event.kind === "slow-began"));
          yield* request(`${origin}/__host/evict`);
          const cutAt = Date.now();
          const done = yield* eventually(events, (all) =>
            all.some((event) => event.kind === "slow-run-ended"),
          );
          const kinds = done.map((event) => event.kind);
          expect(
            kinds.filter((kind) => kind === "slow-began").length,
            "the activity ran twice",
          ).toBe(2);
          expect(kinds.filter((kind) => kind === "slow-ended").length, "and finished once").toBe(1);
          const again = done.filter((event) => event.kind === "slow-began")[1]!;
          yield* Effect.log(`activity began again ${again.at - cutAt} ms after the cut`);
          expect(again.at - cutAt, "it is run again within the next wake").toBeLessThan(15_000);
        }),
    );
  },
);

class Retained extends Context.Service<Retained, Server>()("e2e/apps-next/Retained") {
  static readonly layer = Layer.effect(
    Retained,
    serve(`${packageDir}/example`, {
      APPS_RETENTION_SCHEDULED_MS: "3000",
      APPS_RETENTION_WORKFLOW_MS: "5000",
    }),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

const queryRows = (origin: string, sql: string) =>
  Effect.map(
    json(`${origin}/__host/query`, { method: "POST", body: JSON.stringify({ sql }) }),
    (reply) =>
      (reply as HostReply<{ value: { rows: ReadonlyArray<ReadonlyArray<unknown>> } }>).value.value
        .rows,
  );

const rowsByType = (origin: string) =>
  Effect.map(
    json(`${origin}/__host/query`, {
      method: "POST",
      body: JSON.stringify({
        sql: "SELECT entity_type, entity_id, count(*) FROM cluster_messages GROUP BY 1, 2",
      }),
    }),
    (reply) =>
      (reply as HostReply<{ value: { rows: ReadonlyArray<readonly [string, string, number]> } }>)
        .value.value.rows,
  );

layer(Retained.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "ended runs are pruned from the app's database",
  (it) => {
    it.effect(
      "an ended workflow run and old scheduled runs go, a sleeping run stays, and a cleared run starts again normally",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Retained);
          yield* json(`${origin}/__host/migrate`);
          yield* json(`${origin}/__host/wake`);
          yield* startReminders(origin, "ends", 1, 1);
          yield* startReminders(origin, "sleeps", 1, 60);
          const reminderRows = (rows: ReadonlyArray<readonly [string, string, number]>) =>
            rows.filter(([type]) => type === "Workflow/Reminder").length;
          const before = yield* eventually(rowsByType(origin), (rows) => reminderRows(rows) === 2);
          expect(reminderRows(before)).toBe(2);
          const after = yield* eventually(
            rowsByType(origin),
            (rows) =>
              reminderRows(rows) === 1 &&
              rows.filter(([type]) => type === "ClusterCron/tick").length <= 2,
          );
          expect(reminderRows(after)).toBe(1);
          const runs = yield* queryRows(
            origin,
            "SELECT json_extract(payload, '$.id'), ended_at IS NULL FROM apps_runs WHERE workflow = 'Reminder'",
          );
          expect(runs).toEqual([["sleeps-0", 1]]);
          expect(
            yield* queryRows(
              origin,
              "SELECT name FROM sqlite_master WHERE name = 'apps_runs_ended'",
            ),
          ).toEqual([]);
          expect(yield* json(`${origin}/reminder/sleeps-0`)).toEqual({ state: "suspended" });
          const ticks = after.filter(([type]) => type === "ClusterCron/tick");
          expect(ticks.length).toBeLessThanOrEqual(2);
          yield* startReminders(origin, "ends", 1, 1);
          const mine = yield* eventually(
            reminders(origin, "ends"),
            (rows) => rows.filter((run) => run.kind === "reminder-finished").length >= 2,
          );
          expect(mine.filter((run) => run.kind === "reminder-started")).toHaveLength(2);
          expect(mine.filter((run) => run.kind === "reminder-finished")).toHaveLength(2);
        }),
    );
    it.effect(
      "cleanup() removes ended runs past retention, starts nothing of the app, and answers the database's size",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Retained);
          yield* json(`${origin}/__host/migrate`);
          yield* json(`${origin}/__host/wake`);
          yield* startReminders(origin, "cleaned", 1, 1);
          const reminderRows = (rows: ReadonlyArray<readonly [string, string, number]>) =>
            rows.filter(([type, id]) => type === "Workflow/Reminder" && id.includes("cleaned"))
              .length;
          yield* eventually(
            queryRows(
              origin,
              "SELECT count(*) FROM apps_runs WHERE workflow = 'Reminder' AND ended_at IS NOT NULL",
            ),
            (rows) => Number(rows[0]?.[0] ?? 0) >= 1,
          );
          yield* json(`${origin}/__host/evict`);
          yield* Effect.sleep("6 seconds");
          const cleaned = (yield* json(`${origin}/__host/cleanup`)) as HostReply<{
            readonly status: AppStatus;
            readonly batch: unknown;
          }>;
          const notes = JSON.stringify(cleaned.value.batch ?? null);
          expect(notes, "cleanup says what it did").toContain("apps: cleanup");
          expect(notes, "and starts none of the app's code").not.toContain("apps: runner started");
          expect(typeof cleaned.value.status.databaseBytes).toBe("number");
          const left = yield* rowsByType(origin);
          expect(reminderRows(left), "the ended run's rows are gone").toBe(0);
        }),
    );
  },
);

class Flaky extends Context.Service<Flaky, Server>()("e2e/apps-next/Flaky") {
  static readonly layer = Layer.effect(Flaky, serve(`${packageDir}/testing/failing`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

layer(Flaky.layer, { excludeTestServices: true, timeout: "180 seconds" })(
  "a scheduled job whose run fails",
  (it) => {
    it.effect(
      "retries the slot until it succeeds, across a kill in the middle of the retries, once",
      () =>
        Effect.gen(function* () {
          const flaky = yield* up(Flaky);
          yield* json(`${flaky.origin}/__host/migrate`);
          yield* json(`${flaky.origin}/__host/wake`);
          const at = yield* now;
          yield* Effect.sleep(30_000 - (at % 30_000) + 1_200);
          yield* flaky.killAndRestart(2_000);
          yield* idleAfter(flaky.origin, yield* now);
          const attempts = (yield* json(`${flaky.origin}/attempts`)) as ReadonlyArray<{
            slot: string;
            outcome: string;
            at: number;
          }>;
          const slot = attempts.at(-1)!.slot;
          const mine = attempts.filter((attempt) => attempt.slot === slot);
          expect(mine.map((attempt) => attempt.outcome)).toEqual([
            "failed",
            "failed",
            "failed",
            "succeeded",
          ]);
          // external: workerd's getAlarm() reads null while the alarm handler runs, so wait until none is running.
          const state = yield* eventually(hostState(flaky.origin), (look) => !look.inAlarm);
          expect(state.inAlarm).toBe(false);
          expect(state.alarm).not.toBeNull();
          expect(
            state.log.some((entry) => entry.event === "abort" && entry.at > mine.at(-1)!.at),
          ).toBe(true);
        }),
    );
  },
);

const deployAtPhase = (origin: string, msBefore: number) =>
  Effect.gen(function* () {
    const at = yield* now;
    const untilSlot = 3_000 - (at % 3_000);
    yield* Effect.sleep(untilSlot > msBefore ? untilSlot - msBefore : untilSlot + 3_000 - msBefore);
    const deployedAt = yield* now;
    yield* json(`${origin}/__host/migrate`);
    yield* json(`${origin}/__host/wake`);
    return deployedAt;
  });

interface CronRun {
  readonly job: string;
  readonly slot: string;
  readonly started: number;
  readonly ended: number | null;
}

const overlappingSlotPairs = (rows: ReadonlyArray<CronRun>, job: string, at: number) => {
  const mine = rows.filter((row) => row.job === job);
  const spans = mine.map((row, i) => {
    const rerun = mine.slice(i + 1).find((later) => later.slot === row.slot);
    return { slot: row.slot, start: row.started, end: row.ended ?? rerun?.started ?? at };
  });
  return spans.flatMap((a, i) =>
    spans
      .slice(i + 1)
      .filter((b) => a.slot !== b.slot && b.start < a.end && a.start < b.end)
      .map((b) => [a.slot, b.slot]),
  );
};

layer(Layer.mergeAll(Overlap.layer, OverlapIdle.layer), {
  excludeTestServices: true,
  timeout: "180 seconds",
})("scheduled jobs that outlast their interval", (it) => {
  it.effect("reports each job's overlap flag in describe()", () =>
    Effect.gen(function* () {
      const { origin } = yield* up(Overlap);
      const { value } = (yield* json(`${origin}/__host/describe`)) as HostReply<AppDescription>;
      expect(
        value.scheduledJobs.map((job) => [job.name, job.calculateNextRunFromPrevious]),
      ).toEqual([
        ["default", false],
        ["serial", true],
      ]);
    }),
  );

  it.effect(
    "with the app never let go, Effect's default mode runs one at a time, and so does calculateNextRunFromPrevious",
    () =>
      Effect.gen(function* () {
        const overlap = yield* up(Overlap);
        yield* deployAtPhase(overlap.origin, 500);
        yield* Effect.sleep("20 seconds");
        const rows = (yield* json(`${overlap.origin}/runs`)) as ReadonlyArray<CronRun>;
        const at = yield* now;
        const state = yield* hostState(overlap.origin);
        const firstRun = Math.min(...rows.map((row) => row.started));
        expect(state.log.filter((entry) => entry.event === "abort" && entry.at > firstRun)).toEqual(
          [],
        );
        expect(overlappingSlotPairs(rows, "default", at)).toEqual([]);
        expect(overlappingSlotPairs(rows, "serial", at)).toEqual([]);
        expect(rows.filter((row) => row.job === "default").length).toBeGreaterThanOrEqual(2);
      }),
  );

  it.effect(
    "after the app is let go and woken at a due slot, Effect's default mode overlaps and calculateNextRunFromPrevious does not",
    () =>
      Effect.gen(function* () {
        const overlap = yield* up(OverlapIdle);
        yield* json(`${overlap.origin}/__host/migrate`);
        const deployedAt = yield* deployAtPhase(overlap.origin, 2_600);
        // external: an overlap needs a runner start to land on a due or running slot, which a slow machine can miss in one window; reading the runs wakes the app, so look only between windows the app is left alone in.
        let rows: ReadonlyArray<CronRun> = [];
        let at = 0;
        for (let window = 0; window < 3; window++) {
          yield* Effect.sleep("20 seconds");
          rows = (yield* json(`${overlap.origin}/runs`)) as ReadonlyArray<CronRun>;
          at = yield* now;
          if (overlappingSlotPairs(rows, "default", at).length > 0) break;
        }
        const state = yield* hostState(overlap.origin);
        const firstRun = Math.min(...rows.map((row) => row.started));
        expect(
          state.log.some(
            (entry) => entry.event === "abort" && entry.at > deployedAt && entry.at < firstRun,
          ),
        ).toBe(true);
        expect(overlappingSlotPairs(rows, "default", at).length).toBeGreaterThan(0);
        expect(overlappingSlotPairs(rows, "serial", at)).toEqual([]);
      }),
  );
});

class MultiStatement extends Context.Service<MultiStatement, Server>()(
  "e2e/apps-next/MultiStatement",
) {
  static readonly layer = Layer.effect(
    MultiStatement,
    serve(`${packageDir}/testing/multi-statement`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}
class BrokenMigration extends Context.Service<BrokenMigration, Server>()(
  "e2e/apps-next/BrokenMigration",
) {
  static readonly layer = Layer.effect(
    BrokenMigration,
    serve(`${packageDir}/testing/multi-statement-broken`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

const tablesOf = (origin: string) =>
  Effect.map(
    json(`${origin}/__host/query`, {
      method: "POST",
      body: JSON.stringify({
        sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('notes', 'note_log') ORDER BY name",
      }),
    }),
    (reply) =>
      (
        reply as HostReply<{ value: { rows: ReadonlyArray<readonly [string]> } }>
      ).value.value.rows.map(([name]) => name),
  );

layer(Layer.mergeAll(MultiStatement.layer, BrokenMigration.layer), {
  excludeTestServices: true,
  timeout: "120 seconds",
})("a .sql migration with several statements", (it) => {
  it.effect("runs every statement: strings with semicolons, comments and a trigger's body", () =>
    Effect.gen(function* () {
      const { origin } = yield* up(MultiStatement);
      const { value: migrated } = (yield* json(`${origin}/__host/migrate`)) as HostReply<{
        applied: ReadonlyArray<readonly [number, string]>;
        unknown: ReadonlyArray<readonly [number, string]>;
      }>;
      expect(migrated.applied).toEqual([[1, "create_tables"]]);
      expect(migrated.unknown).toEqual([]);
      const { value: status } = (yield* json(`${origin}/__host/status`)) as HostReply<AppStatus>;
      expect(status.databaseBytes).toBeGreaterThan(0);
      const { value: again } = (yield* json(`${origin}/__host/status`)) as HostReply<AppStatus>;
      expect(again.isolate).toBe(status.isolate);
      yield* request(`${origin}/__host/evict`);
      const { value: other } = (yield* json(`${origin}/__host/status`)) as HostReply<AppStatus>;
      expect(other.isolate).toMatch(/^[0-9a-f-]{36}$/u);
      expect(yield* json(`${origin}/notes`, { method: "POST" })).toEqual({
        notes: [{ text: "first; with a semicolon" }, { text: "second" }],
        log: [
          { note_id: 2, event: "added" },
          { note_id: 2, event: "counted" },
        ],
        indexes: [{ name: "note_log_note" }],
      });
    }),
  );

  it.effect(
    "names the migrations the database has run that this source doesn't have, and runs nothing",
    () =>
      Effect.gen(function* () {
        const { origin } = yield* up(MultiStatement);
        yield* json(`${origin}/__host/migrate`);
        yield* json(`${origin}/later-migration`, { method: "POST" });
        const { value: migrated } = (yield* json(`${origin}/__host/migrate`)) as HostReply<{
          applied: ReadonlyArray<readonly [number, string]>;
          unknown: ReadonlyArray<readonly [number, string]>;
        }>;
        expect(migrated).toEqual({ applied: [], unknown: [[7, "from_a_later_version"]] });
      }),
  );

  it.effect("that fails part-way applies nothing and is not recorded as applied", () =>
    Effect.gen(function* () {
      const { origin } = yield* up(BrokenMigration);
      const first = yield* request(`${origin}/__host/migrate`);
      expect(first.status).toBe(500);
      expect(yield* Effect.orDie(first.text)).toContain("no such table: no_such_table");
      expect(yield* tablesOf(origin)).toEqual([]);
      const again = yield* request(`${origin}/__host/migrate`);
      expect(again.status).toBe(500);
      expect(yield* tablesOf(origin)).toEqual([]);
    }),
  );
});

class ModeJobs extends Context.Service<ModeJobs, Server>()("e2e/apps-next/ModeJobs") {
  static readonly layer = Layer.effect(ModeJobs, serve(`${packageDir}/testing/mode-jobs`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

layer(ModeJobs.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "an app that mounts a job behind a setting",
  (it) => {
    it.effect(
      "is described at deploy with the default's job, then as it runs with its settings",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(ModeJobs);
          const { value: deployed } = (yield* json(
            `${origin}/__host/describe`,
          )) as HostReply<AppDescription>;
          expect(deployed.scheduledJobs.map((job) => job.name)).toEqual(["job-a"]);
          yield* json(`${origin}/__host/migrate`);
          const described = (jobs: ReadonlyArray<string>) =>
            eventually(
              json(`${origin}/__host/state`) as Effect.Effect<
                { description: AppDescription | null },
                never,
                HttpClient.HttpClient
              >,
              (state) =>
                JSON.stringify(state.description?.scheduledJobs.map((job) => job.name)) ===
                JSON.stringify(jobs),
            );
          yield* json(`${origin}/__host/wake`);
          const first = yield* described(["job-a"]);
          expect(first.description?.scheduledJobs.map((job) => job.name)).toEqual(["job-a"]);
          yield* request(`${origin}/__host/settings`, {
            method: "POST",
            body: JSON.stringify({ MODE: "b" }),
          });
          yield* request(`${origin}/__host/evict`);
          yield* json(`${origin}/__host/wake`);
          const restarted = yield* described(["job-b"]);
          expect(restarted.description?.scheduledJobs.map((job) => job.name)).toEqual(["job-b"]);
        }),
    );
  },
);

class JobSettings extends Context.Service<JobSettings, Server>()("e2e/apps-next/JobSettings") {
  static readonly layer = Layer.effect(
    JobSettings,
    serve(`${packageDir}/testing/job-settings`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

layer(JobSettings.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "background work and settings",
  (it) => {
    it.effect(
      "a scheduled job, and an activity of a workflow it starts, read a setting changed after deploy",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(JobSettings);
          const { value: described } = (yield* json(
            `${origin}/__host/describe`,
          )) as HostReply<AppDescription>;
          expect(described.hooks).toEqual({ onLink: 1, onUnlink: 0 });
          yield* json(`${origin}/__host/migrate`);
          yield* json(`${origin}/__host/wake`);
          yield* eventually(
            json(`${origin}/seen`) as Effect.Effect<
              ReadonlyArray<{ mode: string }>,
              never,
              HttpClient.HttpClient
            >,
            (rows) => rows.some((row) => row.mode === "a/none"),
          );
          yield* request(`${origin}/__host/settings`, {
            method: "POST",
            body: JSON.stringify({ MODE: "b", TOPIC: "t1" }),
          });
          yield* request(`${origin}/__host/evict`);
          const since = yield* now;
          yield* json(`${origin}/__host/wake`);
          const seen = yield* eventually(
            json(`${origin}/seen`) as Effect.Effect<
              ReadonlyArray<{ place: string; mode: string; at: number }>,
              never,
              HttpClient.HttpClient
            >,
            (rows) =>
              rows.some((row) => row.place === "job" && row.at > since) &&
              rows.some((row) => row.place === "activity" && row.at > since),
          );
          const recent = seen.filter((row) => row.at > since);
          expect(recent.length).toBeGreaterThan(0);
          expect(new Set(recent.map((row) => `${row.place}:${row.mode}`))).toEqual(
            new Set(["job:b/t1", "activity:b/t1"]),
          );
        }),
    );
  },
);

class RunMemberApp extends Context.Service<RunMemberApp, Server>()("e2e/apps-next/RunMemberApp") {
  static readonly layer = Layer.effect(
    RunMemberApp,
    serve(`${packageDir}/testing/run-member`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

interface MemberUpdate {
  readonly run: {
    readonly kind: string;
    readonly workflow?: string;
    readonly executionId?: string;
  };
  readonly status: string;
  readonly forUser?: string | null;
  readonly payload?: { readonly id?: string };
}

layer(RunMemberApp.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "whose a run is",
  (it) => {
    it.effect(
      "a run is recorded for the member Session.RunsFor names, a run it starts and a run an account hook starts carry that member, and a member's call names no one",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(RunMemberApp);
          yield* json(`${origin}/__host/migrate`);
          const post = (path: string, body: unknown) =>
            json(`${origin}${path}`, {
              method: "POST",
              headers: { "content-type": "application/json", "x-test-user": "caller-1" },
              body: JSON.stringify(body),
            });
          yield* post("/start-owned", { id: "named", userId: "member-a" });
          const { executionId: unnamedRun } = (yield* post("/start-owned", { id: "unnamed" })) as {
            readonly executionId: string;
          };
          yield* post("/start-child", { id: "by-call" });
          const hook = (yield* json(`${origin}/__host/account-event`, {
            method: "POST",
            body: JSON.stringify({
              id: "link-1",
              kind: "linked",
              cause: "link",
              account: {
                name: "service",
                owner: { kind: "user", userId: "member-h" },
                accountId: "acc-1",
                label: "Work",
                externalId: null,
              },
            }),
          })) as { readonly value: { readonly ok: boolean } };
          expect(hook.value.ok, JSON.stringify(hook)).toBe(true);

          const firsts = (state: unknown) => {
            const runs = (state as { telemetry: { runs: ReadonlyArray<MemberUpdate> } }).telemetry
              .runs;
            return new Map(
              runs
                .filter((update) => update.status === "running" && "forUser" in update)
                .map((update) => [update.payload?.id ?? "", update.forUser ?? null] as const),
            );
          };
          const executions = [
            "named",
            "unnamed",
            "child-named",
            "child-unnamed",
            "by-call",
            "hook-link-1",
          ];
          const state = yield* eventually(json(`${origin}/__host/state`), (state) =>
            executions.every((id) => firsts(state).has(id)),
          );
          const forUser = firsts(state);
          expect(Object.fromEntries(executions.map((id) => [id, forUser.get(id)]))).toEqual({
            named: "member-a",
            unnamed: null,
            "child-named": "member-a",
            "child-unnamed": null,
            "by-call": null,
            "hook-link-1": "member-h",
          });
          const ended = (
            state as { telemetry: { runs: ReadonlyArray<MemberUpdate> } }
          ).telemetry.runs
            .filter((update) => update.run.executionId === unnamedRun)
            .map((update) => update.status);
          expect(ended, "a run whose payload names no member still runs").toContain("completed");
        }),
    );
  },
);

class DefaultExport extends Context.Service<DefaultExport, Server>()(
  "e2e/apps-next/DefaultExport",
) {
  static readonly layer = Layer.effect(
    DefaultExport,
    serve(`${packageDir}/testing/default-export`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

layer(DefaultExport.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "an app whose index.ts has a default export and no app",
  (it) => {
    it.effect(
      "is described as failing to start with the export it lacks named, and answers every call with that failure, never as an empty app",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(DefaultExport);
          const { value: description } = (yield* json(
            `${origin}/__host/describe`,
          )) as HostReply<AppDescription>;
          expect(description.startFailure).toMatchObject({
            reason: "start-failed",
            message:
              "AppExportMissing: index.ts has a default export and no `app`. A new-format app exports its Layer by name: replace `export default` with `export const app =`.",
          });
          const refused = yield* request(`${origin}/hello`, { headers: { "x-test-user": "u1" } });
          expect(refused.status).toBe(503);
          expect(refused.headers["x-executor-start-failure"]).toBe("start-failed");
        }),
    );
  },
);

class PlatformProbe extends Context.Service<PlatformProbe, Server>()(
  "e2e/apps-next/PlatformProbe",
) {
  static readonly layer = Layer.effect(
    PlatformProbe,
    serve(`${packageDir}/testing/platform-probe`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

layer(PlatformProbe.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "what the host gives an app",
  (it) => {
    it.effect("serves Config, App.url, FileSystem, KeyValueStore and Accounts from the host", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(PlatformProbe);
        const platform = yield* json(`${origin}/platform`, { headers: { "x-test-user": "u1" } });
        expect(platform).toEqual({
          setting: "hello from settings",
          url: "https://notes.apps.test",
          file: "hello file",
          listing: ["hello.txt"],
          kv: "hello kv",
          token: "token-github-u1",
          slackToken: "token-slack-app",
          chmod: "FileSystem.chmod: chmod is not supported by Executor's file system",
        });
      }),
    );
  },
);

class PublicRoutes extends Context.Service<PublicRoutes, Server>()("e2e/apps-next/PublicRoutes") {
  static readonly layer = Layer.effect(
    PublicRoutes,
    serve(`${packageDir}/testing/public-routes`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

layer(PublicRoutes.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "a public path and the route the router matches",
  (it) => {
    it.effect(
      "a request with no caller runs a route only when the route as registered is public, however the router matched it",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(PublicRoutes);
          const outsider = { "x-test-outsider": "1" };
          const admin = yield* request(`${origin}/open/admin`, { headers: outsider });
          expect(admin.status, "the router's /OPEN/admin is private").toBe(401);
          expect(yield* Effect.orDie(admin.json)).toEqual({ _tag: "UiUnauthorized" });
          const page = yield* request(`${origin}/open/page`, { headers: outsider });
          expect(page.status).toBe(200);
          expect(yield* Effect.orDie(page.text)).toBe("page");
          const hook = yield* request(`${origin}/hooks/in`, { method: "POST", headers: outsider });
          expect(hook.status).toBe(200);
          const member = yield* request(`${origin}/open/admin`, {
            headers: { "x-test-user": "u1" },
          });
          expect(member.status, "a caller reaches the private route").toBe(200);
          expect(yield* Effect.orDie(member.text)).toBe("admin");
          for (const [path, why] of [
            ["/api/secret", "an HttpApi group's /API/secret"],
            ["/p/admin", "a prefixed router's /P/admin"],
            ["/assets/logo.png", "a wildcard under the prefix /ASSETS"],
          ] as const) {
            const refused = yield* request(`${origin}${path}`, { headers: outsider });
            expect(refused.status, `${why} is private`).toBe(401);
          }
          const listing = rpcInit("tools/list", {});
          const mcp = yield* request(`${origin}/MCP`, {
            ...listing,
            headers: { ...listing.headers, ...outsider },
          });
          expect(mcp.status, "the MCP server's /mcp is private").toBe(401);
          const file = yield* request(`${origin}/files/readme.txt`, { headers: outsider });
          expect(file.status, "a wildcard registered as public runs").toBe(200);
          expect(yield* Effect.orDie(file.text)).toBe("public file");
          const apiMember = yield* request(`${origin}/api/secret`, {
            headers: { "x-test-user": "u1" },
          });
          expect(apiMember.status).toBe(200);
        }),
    );
  },
);

class PublicValue extends Context.Service<PublicValue, Server>()("e2e/apps-next/PublicValue") {
  static readonly layer = Layer.effect(
    PublicValue,
    serve(`${packageDir}/testing/public-value`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

layer(PublicValue.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "a public path that names one value of a parameter route",
  (it) => {
    it.effect("fails to start at deploy, saying to declare the route as it is registered", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(PublicValue);
        const { value } = (yield* json(`${origin}/__host/describe`)) as HostReply<AppDescription>;
        expect(value.startFailure).toMatchObject({
          reason: "start-failed",
          message:
            "/u/demo is declared public, but no route is registered as /u/demo: it is one value of /u/:name. Public paths name routes as they are registered: declare /u/:name or /u/*.",
        });
      }),
    );
  },
);

class SettingRace extends Context.Service<SettingRace, Server>()("e2e/apps-next/SettingRace") {
  static readonly layer = Layer.effect(
    SettingRace,
    serve(`${packageDir}/testing/setting-race`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

layer(SettingRace.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "a missing setting read while another request finishes",
  (it) => {
    it.effect(
      "is named in the answer of the request that read it, whatever finishes in between",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(SettingRace);
          const member = { headers: { "x-test-user": "u1" } };
          const slow = yield* Effect.forkChild(request(`${origin}/slow`, member));
          yield* Effect.sleep("150 millis");
          const fast = yield* request(`${origin}/fast`, member);
          expect(fast.status).toBe(200);
          const answered = yield* Fiber.join(slow);
          expect(answered.status).toBe(503);
          expect(answered.headers["x-executor-start-failure"]).toBe("missing-setting");
          const body = (yield* Effect.orDie(answered.json)) as {
            failure: { settings: ReadonlyArray<string> };
          };
          expect(body.failure.settings).toEqual(["TOKEN"]);
        }),
    );
  },
);

class McpElsewhere extends Context.Service<McpElsewhere, Server>()("e2e/apps-next/McpElsewhere") {
  static readonly layer = Layer.effect(
    McpElsewhere,
    serve(`${packageDir}/testing/mcp-elsewhere`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

layer(McpElsewhere.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "an MCP server mounted anywhere but /mcp",
  (it) => {
    it.effect("fails to start at deploy, naming where it answers and where to mount it", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(McpElsewhere);
        const { value } = (yield* json(`${origin}/__host/describe`)) as HostReply<AppDescription>;
        yield* json(`${origin}/__host/migrate`);
        const counted = yield* request(`${origin}/counted`, {
          method: "POST",
          headers: { "x-test-user": "u1" },
        });
        expect(yield* Effect.orDie(counted.text), "describe ran none of the app's routes").toBe(
          "1",
        );
        expect(value.startFailure).toMatchObject({
          reason: "start-failed",
          message:
            "The app's MCP server is mounted at /tools, but Executor reads an app's MCP server only at /mcp: mount it at /mcp (path: \"/mcp\" in McpServer.layerHttpRequestScoped).",
        });
      }),
    );
  },
);

class McpRefused extends Context.Service<McpRefused, Server>()("e2e/apps-next/McpRefused") {
  static readonly layer = Layer.effect(McpRefused, serve(`${packageDir}/testing/mcp-refused`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

layer(McpRefused.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "a route at /mcp that refuses MCP's handshake",
  (it) => {
    it.effect("is described as an MCP server whose state is unknown, with why, not as none", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(McpRefused);
        const { value } = (yield* json(`${origin}/__host/describe`)) as HostReply<AppDescription>;
        expect(value.mcp).toBe("unknown");
        expect(value.unknownReason).toBe(
          "The route at /mcp did not answer MCP's server/discover (status 400).",
        );
      }),
    );
  },
);

class Deadline extends Context.Service<Deadline, Server>()("e2e/apps-next/Deadline") {
  static readonly layer = Layer.effect(Deadline, serve(`${packageDir}/testing/deadline`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

layer(Deadline.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "a request the host has a first-response deadline for",
  (it) => {
    it.effect(
      "is stopped at the deadline when it has not begun its response, so it writes nothing after, and runs to its end with none",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(Deadline);
          const member = { "x-test-user": "u1" };
          const cut = yield* request(`${origin}/slow`, {
            headers: { ...member, "x-test-first-response-ms": "1000" },
          });
          expect(cut.status, "the handler was interrupted before it answered").toBe(499);
          yield* Effect.sleep("3 seconds");
          const after = yield* request(`${origin}/wrote`, { headers: member });
          expect(yield* Effect.orDie(after.text), "nothing was written after the deadline").toBe(
            "no",
          );
          const whole = yield* request(`${origin}/slow`, { headers: member });
          expect(yield* Effect.orDie(whole.text)).toBe("late");
          const wrote = yield* request(`${origin}/wrote`, { headers: member });
          expect(yield* Effect.orDie(wrote.text), "with no deadline it runs to its end").toBe(
            "yes",
          );
        }),
    );
  },
);

class MigrationEdit extends Context.Service<MigrationEdit, Server>()(
  "e2e/apps-next/MigrationEdit",
) {
  static readonly layer = Layer.effect(
    MigrationEdit,
    serve(`${packageDir}/testing/migration-edit/v1`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

const rowsOf = (origin: string, sql: string) =>
  Effect.map(
    json(`${origin}/__host/query`, { method: "POST", body: JSON.stringify({ sql }) }),
    (reply) =>
      (reply as HostReply<{ value: { rows: ReadonlyArray<ReadonlyArray<unknown>> } }>).value.value
        .rows,
  );

layer(MigrationEdit.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "Effect's migrator and SQL transactions, as they are",
  (it) => {
    it.effect(
      "an applied migration edited in a later version is neither run again nor reported; only new ids run",
      () =>
        Effect.gen(function* () {
          const app = yield* up(MigrationEdit);
          const { value: first } = (yield* json(`${app.origin}/__host/migrate`)) as HostReply<{
            applied: ReadonlyArray<readonly [number, string]>;
            unknown: ReadonlyArray<readonly [number, string]>;
          }>;
          expect(first).toEqual({ applied: [[1, "create_notes"]], unknown: [] });
          yield* app.redeployOverSameStorage(`${packageDir}/testing/migration-edit/v2`);
          const { value: second } = (yield* json(`${app.origin}/__host/migrate`)) as HostReply<{
            applied: ReadonlyArray<readonly [number, string]>;
            unknown: ReadonlyArray<readonly [number, string]>;
          }>;
          expect(second).toEqual({ applied: [[2, "create_tags"]], unknown: [] });
          expect(
            (yield* rowsOf(
              app.origin,
              "SELECT name FROM pragma_table_info('notes') ORDER BY cid",
            )).map(([name]) => name),
          ).toEqual(["id", "text"]);
        }),
    );

    it.effect(
      "a statement's error caught inside a transaction leaves the transaction to commit the other statements",
      () =>
        Effect.gen(function* () {
          const app = yield* up(MigrationEdit);
          yield* json(`${app.origin}/__host/migrate`);
          const result = (yield* json(`${app.origin}/caught`, { method: "POST" })) as {
            caught: string;
            notes: ReadonlyArray<string>;
          };
          expect(result.caught).not.toBe("inserted");
          expect(result.notes).toEqual(["first", "second"]);
        }),
    );
  },
);

class AppEvents extends Context.Service<AppEvents, Server>()("e2e/apps-next/AppEvents") {
  static readonly layer = Layer.effect(AppEvents, serve(`${packageDir}/test-apps/events`)).pipe(
    Layer.provide(NodeServices.layer),
    Layer.provideMerge(FetchHttpClient.layer),
  );
}

interface Emitted {
  readonly seq: number;
  readonly build?: string | null;
  readonly name: string;
  readonly id: string;
  readonly occurredAt: number;
  readonly data: unknown;
  readonly member: string | null;
}

layer(AppEvents.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "app events",
  (it) => {
    it.effect("report, in every status, the build the host loaded the copy for", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(AppEvents);
        yield* json(`${origin}/__host/migrate`);
        const { value: status } = (yield* json(`${origin}/__host/status`)) as HostReply<
          AppStatus & { build?: string | null }
        >;
        expect(status.build).toMatch(/^stub-build:/u);
        const { value: settled } = (yield* json(`${origin}/__host/settle`)) as HostReply<{
          status: AppStatus & { build?: string | null };
        }>;
        expect(settled.status.build).toBe(status.build);
      }),
    );
    it.effect(
      "an event Executor has not taken for three days is dropped at the next settle and reported with when it was written",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(AppEvents);
          yield* json(`${origin}/__host/migrate`);
          for (const id of ["old", "new"])
            yield* callTool(
              origin,
              "announce",
              { repo: "acme/api", number: 9, title: "Aged", fail: false, id },
              "u1",
            );
          yield* callTool(origin, "age_event", { id: "old", days: 3.5 }, "u1");
          const { value: settled } = (yield* json(`${origin}/__host/settle`)) as HostReply<{
            events?: ReadonlyArray<Emitted>;
            eventsDropped?: { count: number; oldestAt: number };
          }>;
          expect(settled.events?.map((event) => event.id)).toEqual(["new"]);
          const dropped = (
            (yield* json(`${origin}/__host/state`)) as {
              eventsDropped: ReadonlyArray<{ count: number; oldestAt: number }>;
            }
          ).eventsDropped;
          expect(
            dropped.map((drop) => drop.count),
            "the host's own settle or wake, or this one, was told of the drop once",
          ).toEqual([1]);
          expect(Date.now() - dropped[0]!.oldestAt).toBeGreaterThan(3 * 24 * 60 * 60_000);
          const { value: again } = (yield* json(`${origin}/__host/settle`)) as HostReply<{
            eventsDropped?: unknown;
          }>;
          expect(again.eventsDropped).toBeUndefined();
          const taken = settled.events?.at(-1)?.seq ?? 0;
          yield* json(`${origin}/__host/events-taken?through=${taken}`, { method: "POST" });
        }),
    );
    it.effect(
      "are advertised and listed on the app's own MCP server, for 2026-07-28, with webhook delivery",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(AppEvents);
          const discover = yield* rpc(origin, "server/discover", {}, "u1");
          expect(discover.result.capabilities.events).toEqual({});
          expect(discover.result.capabilities.tools).toBeDefined();
          const listed = yield* rpc(origin, "events/list", {}, "u1");
          expect(listed.result.events).toEqual([
            {
              name: "issue.opened",
              description: "An issue was opened in a watched repository.",
              delivery: ["webhook"],
              inputSchema: {
                type: "object",
                properties: { repo: { type: "string" } },
                additionalProperties: false,
              },
              payloadSchema: expect.objectContaining({ type: "object" }),
            },
          ]);
          const subscribed = yield* rpc(
            origin,
            "events/subscribe",
            {
              name: "issue.opened",
              delivery: { mode: "webhook", url: "https://hooks.example.test/e", secret: "whsec_x" },
            },
            "u1",
          );
          expect(subscribed.error.code).toBe(-32601);
        }),
    );
    it.effect(
      "are declared in the description and handed to the host at each settle until it takes them; a rolled-back emit is not",
      () =>
        Effect.gen(function* () {
          const { origin } = yield* up(AppEvents);
          const { value: described } = (yield* json(`${origin}/__host/describe`)) as HostReply<{
            events: ReadonlyArray<{ name: string; filters: unknown }>;
          }>;
          expect(described.events).toEqual([
            expect.objectContaining({
              name: "issue.opened",
              description: "An issue was opened in a watched repository.",
              filters: {
                type: "object",
                properties: { repo: { type: "string" } },
                additionalProperties: false,
              },
            }),
          ]);
          yield* json(`${origin}/__host/migrate`);
          yield* callTool(
            origin,
            "open_issue",
            { repo: "acme/api", number: 1, title: "Broken", fail: false },
            "u1",
          );
          yield* callTool(
            origin,
            "open_issue",
            { repo: "acme/api", number: 2, title: "Undone", fail: true },
            "u1",
          );
          yield* callTool(
            origin,
            "announce",
            { repo: "acme/web", number: 3, title: "Kept", fail: true, id: "kept", member: "u2" },
            "u1",
          );
          const settle = Effect.map(
            json(`${origin}/__host/settle`),
            (reply) => (reply as HostReply<{ events?: ReadonlyArray<Emitted> }>).value.events,
          );
          const first = yield* settle;
          const { value: copy } = (yield* json(`${origin}/__host/status`)) as HostReply<
            AppStatus & { build?: string | null }
          >;
          expect(copy.build).toMatch(/^stub-build:/u);
          expect(
            first?.map(({ name, id, data, member, build }) => ({ name, id, data, member, build })),
          ).toEqual([
            {
              name: "issue.opened",
              id: "acme/api#1",
              data: { repo: "acme/api", number: 1, title: "Broken" },
              member: null,
              build: copy.build,
            },
            {
              name: "issue.opened",
              id: "kept",
              data: { repo: "acme/web", number: 3, title: "Kept" },
              member: "u2",
              build: copy.build,
            },
          ]);
          const again = yield* settle;
          expect(again?.map((event) => event.id)).toEqual(["acme/api#1", "kept"]);
          yield* json(`${origin}/__host/events-taken?through=${first![0]!.seq}`, {
            method: "POST",
          });
          expect((yield* settle)?.map((event) => event.id)).toEqual(["kept"]);
          yield* json(`${origin}/__host/events-taken?through=${first![1]!.seq}`, {
            method: "POST",
          });
          expect(yield* settle).toBeUndefined();
        }),
    );
  },
);

layer(NodeServices.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "an app's bundle",
  (it) => {
    it.effect(
      "carries none of apps/testing or its SQLite driver when the app does not import them",
      () =>
        Effect.gen(function* () {
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const fs = yield* FileSystem.FileSystem;
          const out = yield* fs.makeTempDirectoryScoped({ prefix: "apps-bundle-" });
          const output = yield* spawner.string(
            ChildProcess.make("node", [
              `${packageDir}/testing/build.ts`,
              `${packageDir}/template`,
              `${out}/app.mjs`,
            ]),
          );
          const { inputs } = JSON.parse(output.trim().split("\n").at(-1)!) as {
            inputs: ReadonlyArray<string>;
          };
          expect(inputs).toContain("src/runtime.ts");
          expect(
            inputs.filter(
              (input) => input === "src/testing.ts" || input.includes("sql-sqlite-node"),
            ),
          ).toEqual([]);
        }).pipe(Effect.scoped),
    );
  },
);

class EventUnregistered extends Context.Service<EventUnregistered, Server>()(
  "e2e/apps-next/EventUnregistered",
) {
  static readonly layer = Layer.effect(
    EventUnregistered,
    serve(`${packageDir}/testing/event-unregistered`),
  ).pipe(Layer.provide(NodeServices.layer), Layer.provideMerge(FetchHttpClient.layer));
}

layer(EventUnregistered.layer, { excludeTestServices: true, timeout: "120 seconds" })(
  "an event no MCP server registers",
  (it) => {
    it.effect("refuses the deploy, naming the event, and describes no events", () =>
      Effect.gen(function* () {
        const { origin } = yield* up(EventUnregistered);
        const { value: described } = (yield* json(`${origin}/__host/describe`)) as HostReply<
          AppDescription & { events?: ReadonlyArray<unknown> }
        >;
        expect(described.startFailure?.reason).toBe("start-failed");
        expect(described.startFailure?.message).toBe(
          '"issue.opened" is an event the app declares with McpServer.event but no MCP server of the app registers with McpServer.events.',
        );
        expect(described.events).toEqual([]);
      }),
    );
  },
);
